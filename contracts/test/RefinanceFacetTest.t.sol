// test/RefinanceFacetTest.t.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {FeeOnTransferERC20Mock} from "./mocks/FeeOnTransferERC20Mock.sol";
import {LibTestLienRecord} from "./helpers/LibTestLienRecord.sol";
import {Vm} from "forge-std/Vm.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {AutoLifecycleSettingsFacet} from "../src/facets/AutoLifecycleSettingsFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {ClaimViewFacet} from "../src/facets/ClaimViewFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {CollateralConcentrationFacet} from "../src/facets/CollateralConcentrationFacet.sol";
import {LibCollateralStamp} from "../src/libraries/LibCollateralStamp.sol";
import {LoanClockFacet} from "../src/facets/LoanClockFacet.sol";
import {MetricsFacet} from "../src/facets/MetricsFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferMatchFacet} from "../src/facets/OfferMatchFacet.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {RefinanceFacet} from "../src/facets/RefinanceFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {TreasuryFacet} from "../src/facets/TreasuryFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {VPFIDiscountAccumulatorFacet} from "../src/facets/VPFIDiscountAccumulatorFacet.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {LibAcceptTerms} from "../src/libraries/LibAcceptTerms.sol";
import {LibEncumbrance} from "../src/libraries/LibEncumbrance.sol";
import {LibRefinanceNetting} from "../src/libraries/LibRefinanceNetting.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibAcceptTestSigner} from "./helpers/LibAcceptTestSigner.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {RefinancePayoffPermitHelper} from "./helpers/RefinancePayoffPermitHelper.sol";
import {RefinancePayoffFacet} from "../src/facets/RefinancePayoffFacet.sol";
import {MockPermit2} from "./mocks/MockPermit2.sol";
import {LibPermit2, ISignatureTransfer} from "../src/libraries/LibPermit2.sol";
import {LibRefinancePayoff} from "../src/libraries/LibRefinancePayoff.sol";
import {LibTestTiming} from "./helpers/LibTestTiming.sol";
import {IntegratorFacet} from "../src/facets/IntegratorFacet.sol";
import {LibIntegrator} from "../src/libraries/LibIntegrator.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {OfferPostCommit} from "../script/lib/OfferPostCommit.sol";

/// @dev Drives {LibRefinanceNetting} directly. Each case runs inside ONE call,
///      because the record is transient: it is meant to live for one
///      transaction, and forge ≥ 1.8 gives each top-level test call its own.
contract RefinanceNettingHarness {
    LibVaipakam.Offer internal offer;

    function isRefinanceAccept(LibVaipakam.OfferType offerType, uint256 target)
        external
        returns (bool)
    {
        offer.offerType = offerType;
        offer.refinanceTargetLoanId = target;
        return LibRefinanceNetting.isRefinanceAccept(offer);
    }

    function parkThenTake(
        uint256 offerId,
        address lender,
        address asset,
        uint256 amount,
        address takeLender,
        address takeAsset
    ) external returns (uint256) {
        LibRefinanceNetting.park(offerId, lender, asset, amount);
        return LibRefinanceNetting.take(offerId, takeLender, takeAsset);
    }

    function takeTwice(uint256 offerId, address lender, address asset, uint256 amount)
        external
    {
        LibRefinanceNetting.park(offerId, lender, asset, amount);
        LibRefinanceNetting.take(offerId, lender, asset);
        LibRefinanceNetting.take(offerId, lender, asset);
    }

    function parkTwice(uint256 offerId, address lender, address asset, uint256 amount)
        external
    {
        LibRefinanceNetting.park(offerId, lender, asset, amount);
        LibRefinanceNetting.park(offerId, lender, asset, amount);
    }

    function parkTwoOffers(address lender, address asset) external returns (uint256, uint256) {
        LibRefinanceNetting.park(1, lender, asset, 11);
        LibRefinanceNetting.park(2, lender, asset, 22);
        return (
            LibRefinanceNetting.take(2, lender, asset),
            LibRefinanceNetting.take(1, lender, asset)
        );
    }

    function take(uint256 offerId, address lender, address asset) external returns (uint256) {
        return LibRefinanceNetting.take(offerId, lender, asset);
    }

    /// @dev The owner total and the free balance it hides, read while two
    ///      records are parked, after one take, and after both.
    function parkedAndFree(address lender, address asset, uint256 raw)
        external
        returns (uint256[6] memory r)
    {
        LibRefinanceNetting.park(1, lender, asset, 11);
        LibRefinanceNetting.park(2, lender, asset, 22);
        r[0] = LibRefinanceNetting.parkedOf(lender, asset);
        r[1] = LibEncumbrance.freeBalance(lender, asset, 0, raw);
        LibRefinanceNetting.take(1, lender, asset);
        r[2] = LibRefinanceNetting.parkedOf(lender, asset);
        r[3] = LibEncumbrance.freeBalance(lender, asset, 0, raw);
        LibRefinanceNetting.take(2, lender, asset);
        r[4] = LibRefinanceNetting.parkedOf(lender, asset);
        r[5] = LibEncumbrance.freeBalance(lender, asset, 0, raw);
    }
}

/**
 * @title  RefinanceFacetTest
 * @notice The refinance flow (#3042): a lender accepts — or the matcher fills —
 *         the borrower's refinance-tagged offer, and in that one transaction
 *         the new lender's net principal pays the old lender inside the
 *         Diamond, the borrower's wallet pays only the difference (the old
 *         loan's interest and the new loan's initiation fee) through the
 *         single-use Permit2 payoff permit attached to the request (#1558),
 *         and the old loan closes as Repaid. Every amount here is measured on real balances:
 *         no vault call is mocked and the Diamond is never pre-funded, so a
 *         leg paid from the wrong place shows up as a wrong balance.
 */
contract RefinanceFacetTest is SetupTest {
    uint256 internal constant P = 100 ether;
    uint256 internal constant COLLATERAL = 1800 ether;
    uint256 internal constant OLD_RATE_BPS = 500;
    uint256 internal constant NEW_RATE_BPS = 400;
    /// @dev The fee constants the fixture loan is born under: the treasury's
    ///      cut on interest and an opening fee of 1.20% a year for 30 days. A
    ///      third-party matcher takes a 20% slice of the fee charged; on a
    ///      direct accept the accepting party made the fill and, being a party
    ///      to the loan, is paid no slice (#4226).
    uint256 internal constant TREASURY_FEE_BPS = 1000; // #3649
    uint256 internal constant LIF = (P * 120 * 30) / (365 * 10_000);
    uint256 internal constant MATCHER_BPS = 2000;

    address internal newLender;
    uint256 internal newLenderPk;
    uint256 internal oldLoanId;
    uint256 internal taggedOfferId;

    function setUp() public {
        setupHelper();
        mockOracleLiquidity(mockERC20, LibVaipakam.LiquidityStatus.Liquid);
        mockOraclePrice(mockERC20, 1e8, 8);
        mockOracleLiquidity(mockCollateralERC20, LibVaipakam.LiquidityStatus.Liquid);
        mockOraclePrice(mockCollateralERC20, 1e8, 8);

        address lenderVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender);
        address borrowerVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrower);
        vm.prank(lender);
        ERC20(mockERC20).approve(lenderVault, type(uint256).max);
        vm.prank(borrower);
        ERC20(mockCollateralERC20).approve(borrowerVault, type(uint256).max);

        vm.prank(lender);
        uint256 lenderOfferId = LibTestOfferPost.poster().createOffer(address(diamond), 
            _params(LibVaipakam.OfferType.Lender, OLD_RATE_BPS, COLLATERAL, 0),
            type(uint64).max
        );
        oldLoanId = _signAndAcceptOffer(borrower, borrowerPk, lenderOfferId);

        vm.prank(borrower);
        AutoLifecycleSettingsFacet(address(diamond)).setAutoRefinanceCaps(
            oldLoanId, true, 600, uint64(block.timestamp + 365 days)
        );
        vm.prank(borrower);
        taggedOfferId = LibTestOfferPost.poster().createOffer(address(diamond), 
            _params(LibVaipakam.OfferType.Borrower, NEW_RATE_BPS, COLLATERAL, oldLoanId),
            type(uint64).max
        );
        // #1558 — the wallet's share is pulled through the request's payoff
        // permit, never a Diamond allowance, so the borrower holds none.
        vm.prank(borrower);
        ERC20(mockERC20).approve(address(diamond), 0);
        RefinancePayoffPermitHelper.attach(address(diamond), borrower, mockERC20, taggedOfferId);

        // The accept pulls the new lender's principal from their WALLET into
        // their vault, so the new lender holds exactly P there and nothing in
        // the vault beforehand — the netting then has nothing to hide behind.
        (newLender, newLenderPk) = makeAddrAndKey("refiNewLender");
        ERC20Mock(mockERC20).mint(newLender, P);
        vm.prank(newLender);
        ERC20(mockERC20).approve(address(diamond), type(uint256).max);
    }

    // ─── Fixture helpers ──────────────────────────────────────────────

    function _params(
        LibVaipakam.OfferType offerType,
        uint256 rateBps,
        uint256 collateral,
        uint256 target
    ) internal view returns (LibVaipakam.CreateOfferParams memory) {
        return LibVaipakam.CreateOfferParams({
            integrator: address(0),
            lifecycleFlex: 0,
            offerType: offerType,
            lendingAsset: mockERC20,
            amount: P,
            interestRateBps: rateBps,
            collateralAsset: mockCollateralERC20,
            collateralAmount: collateral,
            durationDays: 30,
            assetType: LibVaipakam.AssetType.ERC20,
            tokenId: 0,
            quantity: 0,
            creatorRiskAndTermsConsent: true,
            prepayAsset: mockERC20,
            collateralAssetType: LibVaipakam.AssetType.ERC20,
            collateralTokenId: 0,
            collateralQuantity: 0,
            allowsPartialRepay: false,
            allowsPrepayListing: false,
            allowsParallelSale: false,
            amountMax: P,
            interestRateBpsMax: rateBps,
            collateralAmountMax: collateral,
            periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
            expiresAt: 0,
            // A refinance request is all-or-nothing; a plain lender offer here
            // is partial-fillable so the matcher can fill it.
            fillMode: target != 0 ? LibVaipakam.FillMode.Aon : LibVaipakam.FillMode.Partial,
            refinanceTargetLoanId: target,
            useFullTermInterest: false,
            linkKind: 0,
            linkMarginBps: 0,
            rateFarFromAverageAcknowledged: false,
            minLiquidationLtvBps: 0,
            maxLiqDiscountBps: 10_000,
            dueBy: 0
        });
    }

    function _vault(address user) internal returns (address) {
        return VaultFactoryFacet(address(diamond)).getOrCreateUserVault(user);
    }

    /// @dev What `who` owns of the principal asset: its balance plus, since
    ///      #3205 part 2, the free money credited to its vault (a vault
    ///      address carries no such credit, so a vault read is its balance).
    function _bal(address who) internal view returns (uint256) {
        return _owned(who, mockERC20);
    }

    function _treasury() internal view returns (uint256) {
        return TreasuryFacet(address(diamond)).getTreasuryBalance(mockERC20);
    }

    function _accept() internal returns (uint256) {
        return _signAndAcceptOffer(newLender, newLenderPk, taggedOfferId);
    }

    /// @dev The old lender's settlement for an opt-out (pro-rata) loan after
    ///      `elapsed`, within term: interest accrued, its treasury cut, and
    ///      what the old lender is owed.
    function _expectedSettlement(uint256 elapsed)
        internal
        pure
        returns (uint256 interest, uint256 treasuryFee, uint256 lenderDue)
    {
        interest = (P * OLD_RATE_BPS * elapsed) / (10_000 * 365 days);
        treasuryFee = (interest * TREASURY_FEE_BPS) / 10_000;
        lenderDue = P + interest - treasuryFee;
    }

    /// @dev Reads the one `RefinancePayoffSettled` the recorded logs carry.
    function _payoffLegs(Vm.Log[] memory logs)
        internal
        pure
        returns (uint256 newLenderToOldLender, uint256 borrowerToOldLender, uint256 borrowerToTreasury)
    {
        bool found;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] != RefinanceFacet.RefinancePayoffSettled.selector) continue;
            require(!found, "one payoff event per refinance");
            found = true;
            (newLenderToOldLender, borrowerToOldLender, borrowerToTreasury) =
                abi.decode(logs[i].data, (uint256, uint256, uint256));
        }
        require(found, "RefinancePayoffSettled not emitted");
    }

    // ─── The netted payoff ────────────────────────────────────────────

    /// @notice The new lender's net principal goes straight to the old lender's
    ///         vault; the borrower's wallet pays exactly the old loan's interest
    ///         plus the new loan's initiation fee, and nothing else moves.
    function test_NetPrincipalPaysOldLender_BorrowerPaysOnlyTheDifference() public {
        vm.warp(block.timestamp + 15 days);
        (uint256 interest, uint256 treasuryFee, uint256 lenderDue) = _expectedSettlement(15 days);
        uint256 lif = LIF;
        uint256 net = P - lif;

        uint256 oldLenderVaultBefore = _bal(_vault(lender));
        uint256 newLenderVaultBefore = _bal(_vault(newLender));
        uint256 newLenderWalletBefore = _bal(newLender);
        uint256 borrowerWalletBefore = _bal(borrower);
        uint256 diamondBefore = _bal(address(diamond));
        uint256 treasuryBefore = _treasury();

        vm.recordLogs();
        uint256 newLoanId = _accept();
        (uint256 a, uint256 b, uint256 d) = _payoffLegs(vm.getRecordedLogs());

        assertEq(a, net, "leg: the whole net principal goes to the old lender");
        assertEq(b, lenderDue - net, "leg: the borrower tops up the old lender's due");
        assertEq(d, treasuryFee, "leg: the borrower pays the treasury fee");

        assertEq(_bal(_vault(lender)) - oldLenderVaultBefore, lenderDue, "old lender's vault receives exactly the due");
        // The principal passes through the new lender's vault: in from their
        // wallet, out as LIF + net principal, nothing left behind.
        assertEq(_bal(_vault(newLender)), newLenderVaultBefore, "new lender's vault holds nothing afterwards");
        assertEq(
            newLenderWalletBefore - _bal(newLender),
            P,
            "new lender's wallet funds the principal (no matcher slice to a party)"
        );
        assertEq(
            borrowerWalletBefore - _bal(borrower),
            interest + lif,
            "borrower pays only the old interest and the initiation fee"
        );
        assertEq(
            _treasury() - treasuryBefore,
            treasuryFee + lif,
            "treasury accrues the interest cut and its share of the initiation fee"
        );
        // Treasury is the Diamond in this fixture: the Diamond's balance moves
        // by the treasury's accrual and nothing else, so no leg left funds
        // sitting in the Diamond.
        assertEq(_bal(address(diamond)) - diamondBefore, _treasury() - treasuryBefore, "no Diamond-held residue");

        MockPermit2 m = MockPermit2(LibPermit2.PERMIT2);
        assertEq(m.lastOwner(), borrower, "the wallet's share comes from the borrower");
        (address pulledTo, uint256 pulled) = m.lastTransferDetails();
        assertEq(pulledTo, address(diamond), "into the Diamond, through the permit");
        assertEq(pulled, interest + lif, "one pull of exactly the wallet's share");
        assertEq(ERC20(mockERC20).allowance(borrower, address(diamond)), 0, "no Diamond allowance used");

        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(oldLoanId).status),
            uint8(LibVaipakam.LoanStatus.Repaid),
            "old loan Repaid in the same transaction"
        );
        LibVaipakam.Loan memory newLoan = LoanFacet(address(diamond)).getLoanDetails(newLoanId);
        assertEq(uint8(newLoan.status), uint8(LibVaipakam.LoanStatus.Active), "new loan Active");
        assertEq(newLoan.principal, P, "new loan owes the whole principal");
        assertEq(newLoan.lender, newLender, "new loan funded by the accepting lender");
        (, uint256 claim, ) = ClaimViewFacet(address(diamond)).getClaimableAmount(oldLoanId, true);
        assertEq(claim, lenderDue, "old lender's claim is the due");
    }

    /// @notice The payoff permit needs to cover only the difference: a permit
    ///         for exactly the old interest plus the initiation fee completes
    ///         the refinance, and one wei less refuses the whole accept by
    ///         name, leaving both loans and every balance untouched.
    event IntegratorShareSettled(
        uint256 indexed loanId,
        address indexed integrator,
        address indexed asset,
        uint256 offerId,
        uint256 amount,
        bool delivered,
        LibIntegrator.Refusal refusal
    );

    /// @dev #4475 — replace the fixture's refinance request with one that
    ///      carries the borrower's opening-stamp bound.
    function _requestWithBound(uint16 minLine, uint16 maxDiscount) internal {
        vm.warp(vm.getBlockTimestamp() + 1 days); // past the cancel cooldown
        vm.prank(borrower);
        OfferCancelFacet(address(diamond)).cancelOffer(taggedOfferId);
        LibVaipakam.CreateOfferParams memory p =
            _params(LibVaipakam.OfferType.Borrower, NEW_RATE_BPS, COLLATERAL, oldLoanId);
        p.minLiquidationLtvBps = minLine;
        p.maxLiqDiscountBps = maxDiscount;
        vm.prank(borrower);
        taggedOfferId = LibTestOfferPost.poster().createOffer(address(diamond), p, type(uint64).max);
        RefinancePayoffPermitHelper.attach(address(diamond), borrower, mockERC20, taggedOfferId);
        vm.warp(vm.getBlockTimestamp() + 15 days);
    }

    /// @notice #4475 — the replacement loan's stamp is taken against the
    ///         bound the refinance request carries: at the bound it opens.
    function test_4475_refinanceAtTheBoundOpens() public {
        (uint16 line, uint16 discount) =
            CollateralConcentrationFacet(address(diamond)).getOpeningStamp(mockCollateralERC20, mockERC20);
        _requestWithBound(line, discount);
        uint256 newLoanId = _accept();
        LibVaipakam.Loan memory ln = LoanFacet(address(diamond)).getLoanDetails(newLoanId);
        assertEq(ln.liquidationLtvBpsAtInit, line, "line");
        assertEq(ln.liqDiscountBpsAtInit, discount, "discount");
    }

    /// @notice #4475 — one step outside the request's bound refuses the
    ///         whole refinance; the old loan stays open.
    function test_4475_refinanceLineOneStepBelowTheBoundIsRefused() public {
        (uint16 line, uint16 discount) =
            CollateralConcentrationFacet(address(diamond)).getOpeningStamp(mockCollateralERC20, mockERC20);
        _requestWithBound(line + 1, discount);
        _acceptExpectingRevert(
            abi.encodeWithSelector(LibCollateralStamp.OpeningStampBelowBound.selector, line, line + 1, discount, discount)
        );
        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(oldLoanId).status),
            uint8(LibVaipakam.LoanStatus.Active),
            "old loan stays open"
        );
    }

    /// @notice #3682 — a refinance request naming an integrator pays it when
    ///         the request is accepted, and the settlement event names the
    ///         REPLACEMENT loan the accept opens (not the old one).
    function test_3682_integratorSettlementNamesTheReplacementLoan() public {
        address integ = makeAddr("integrator");
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(makeAddr("integPayout"));
        IntegratorFacet(address(diamond)).setIntegrator(integ, makeAddr("integPayout"), 0, "Acme", new address[](0));
        vm.warp(vm.getBlockTimestamp() + 1 days); // past the cancel cooldown
        vm.prank(borrower);
        OfferCancelFacet(address(diamond)).cancelOffer(taggedOfferId);
        LibVaipakam.CreateOfferParams memory p =
            _params(LibVaipakam.OfferType.Borrower, NEW_RATE_BPS, COLLATERAL, oldLoanId);
        p.integrator = integ;
        vm.prank(borrower);
        taggedOfferId = LibTestOfferPost.poster().createOffer(address(diamond), p, type(uint64).max);
        RefinancePayoffPermitHelper.attach(address(diamond), borrower, mockERC20, taggedOfferId);
        vm.warp(vm.getBlockTimestamp() + 15 days);

        (uint256 created,) = MetricsFacet(address(diamond)).getGlobalCounts();
        vm.recordLogs();
        uint256 newLoanId = _accept();
        assertEq(newLoanId, created + 1, "the accept opened the next loan");
        assertTrue(newLoanId != oldLoanId);

        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 seen;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(diamond) || logs[i].topics[0] != IntegratorShareSettled.selector) continue;
            ++seen;
            assertEq(uint256(logs[i].topics[1]), newLoanId, "the settlement names the replacement loan");
            (, , bool delivered,) = abi.decode(logs[i].data, (uint256, uint256, bool, LibIntegrator.Refusal));
            assertTrue(delivered);
        }
        assertEq(seen, 1, "one settlement");
    }

    function test_PermitCoversOnlyTheDifference() public {
        vm.warp(block.timestamp + 15 days);
        (uint256 interest, , ) = _expectedSettlement(15 days);
        uint256 difference = interest + LIF;

        RefinancePayoffPermitHelper.attachCapped(
            address(diamond), borrower, mockERC20, taggedOfferId, difference - 1
        );
        LibAcceptTerms.AcceptTerms memory t = LibAcceptTestSigner.buildTerms(
            address(diamond), newLender, taggedOfferId, true, 0
        );
        bytes memory sig = LibAcceptTestSigner.sign(address(diamond), t, newLenderPk);
        uint256 newLenderVaultBefore = _bal(_vault(newLender));
        vm.prank(newLender);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibRefinancePayoff.RefinancePayoffAboveSigned.selector,
                taggedOfferId,
                difference,
                difference - 1
            )
        );
        OfferAcceptFacet(address(diamond)).acceptOffer(taggedOfferId, t, sig);
        assertEq(_bal(_vault(newLender)), newLenderVaultBefore, "a refused refinance moves nothing");
        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(oldLoanId).status),
            uint8(LibVaipakam.LoanStatus.Active),
            "old loan still Active after the refused accept"
        );

        RefinancePayoffPermitHelper.attachCapped(
            address(diamond), borrower, mockERC20, taggedOfferId, difference
        );
        _accept();
        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(oldLoanId).status),
            uint8(LibVaipakam.LoanStatus.Repaid),
            "old loan Repaid"
        );
        (, , , , , address signerAfter, uint256 maxAfter, , , ,) = RefinancePayoffFacet(address(diamond))
            .getRefinancePayoff(oldLoanId, taggedOfferId, 0);
        assertEq(signerAfter, address(0), "the permit is spent");
        assertEq(maxAfter, 0, "nothing stays authorised");
    }

    /// @notice The old lender claims their due out of their vault afterwards.
    function test_OldLenderClaimsTheDue() public {
        vm.warp(block.timestamp + 15 days);
        (, , uint256 lenderDue) = _expectedSettlement(15 days);
        _accept();
        uint256 walletBefore = _bal(lender);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(oldLoanId);
        assertEq(_bal(lender) - walletBefore, lenderDue, "old lender claims exactly the due");
    }

    /// @notice #3562 — a refinance settles the old loan on the old lender's
    ///         entry and records the new lender's own entry on the new loan.
    function test_EntryAnchors_OldLoanKeepsItsOwnNewLoanStampsFresh() public {
        vm.warp(block.timestamp + 15 days);
        uint256 newLoanId = _accept();
        VPFIDiscountAccumulatorFacet acc = VPFIDiscountAccumulatorFacet(address(diamond));
        assertEq(acc.lenderHoldDiscountView(oldLoanId, lender).entryHolder, lender, "the old loan keeps its entry");
        VPFIDiscountAccumulatorFacet.LenderHoldView memory v = acc.lenderHoldDiscountView(newLoanId, newLender);
        assertEq(v.entryHolder, newLender, "the new loan records the new lender");
        assertEq(v.enteredAt, block.timestamp, "at the refinance");
    }

    /// @notice A refinance in the grace window completes, and the late fee it
    ///         charges reaches the old lender through the same legs: their
    ///         vault receives the whole recorded claim and the borrower pays
    ///         the rest of it beyond the net principal.
    function test_GraceWindow_CompletesAndPaysTheLateFee() public {
        LibVaipakam.Loan memory l = LoanFacet(address(diamond)).getLoanDetails(oldLoanId);
        vm.warp(uint256(l.startTime) + uint256(l.durationDays) * 1 days + 3 days);
        uint256 net = P - LIF;
        uint256 oldLenderVaultBefore = _bal(_vault(lender));

        vm.recordLogs();
        _accept();
        (uint256 a, uint256 b, ) = _payoffLegs(vm.getRecordedLogs());

        (, uint256 claim, ) = ClaimViewFacet(address(diamond)).getClaimableAmount(oldLoanId, true);
        (, , uint256 inTermDue) = _expectedSettlement(30 days);
        assertGt(claim, inTermDue, "the grace late fee is part of the due");
        assertEq(_bal(_vault(lender)) - oldLenderVaultBefore, claim, "old lender's vault receives the whole due");
        assertEq(a, net, "net principal to the old lender");
        assertEq(b, claim - net, "borrower pays the rest of the due, late fee included");
    }

    // ─── The hour after a pause ───────────────────────────────────────

    /// @notice PLT-128 — a refinance request does not wait the hour after a
    ///         pause: it completes the moment the pause ends.
    function test_refinanceFillsInsideTheHourAfterAPause() public {
        AdminFacet(address(diamond)).pause();
        vm.warp(vm.getBlockTimestamp() + 10 minutes);
        AdminFacet(address(diamond)).unpause();
        uint256 endedAt = vm.getBlockTimestamp();
        uint256 newLoanId = _accept();
        assertEq(vm.getBlockTimestamp(), endedAt, "no wait at all");
        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(oldLoanId).status),
            uint8(LibVaipakam.LoanStatus.Repaid),
            "the old loan is paid"
        );
        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(newLoanId).status),
            uint8(LibVaipakam.LoanStatus.Active)
        );
    }

    // ─── Collateral ───────────────────────────────────────────────────

    /// @notice A carry-over refinance keeps the collateral under one lien.
    function test_CarryOver_CollateralStaysLockedOnce() public {
        uint256 newLoanId = _accept();
        LibTestLienRecord.follows(address(diamond), newLoanId);
        assertEq(LibTestLienRecord.row(address(diamond), oldLoanId).class_, 0, "the old loan's row ended");
        assertEq(
            MetricsFacet(address(diamond)).getEncumbered(borrower, mockCollateralERC20, 0),
            COLLATERAL,
            "one lien, carried over"
        );
    }

    /// @notice #3379 B3 part 2c — a carry-over request signed the way the
    ///         scripts and the app sign it (`OfferPostCommit.post`) names the
    ///         carry-over header (nothing new set aside), and the creator's
    ///         vault takes it.
    function test_CarryOver_SignedRequestPosts() public {
        vm.warp(block.timestamp + 5 minutes + 1);
        vm.prank(borrower);
        OfferCancelFacet(address(diamond)).cancelOffer(taggedOfferId);
        LibVaipakam.CreateOfferParams memory p =
            _params(LibVaipakam.OfferType.Borrower, NEW_RATE_BPS, COLLATERAL, oldLoanId);
        assertTrue(OfferPostCommit.carryOver(address(diamond), borrower, p), "builder reads a carry-over");
        vm.startPrank(borrower);
        uint256 id = OfferPostCommit.post(borrowerPk, address(diamond), p, type(uint64).max);
        vm.stopPrank();
        assertTrue(OfferCancelFacet(address(diamond)).getOfferDetails(id).refinanceCarryOver, "carry-over request");
    }

    /// @notice A request that pledges fresh collateral returns the old
    ///         collateral to the borrower, and the payoff nets the same way.
    function test_FreshPledge_ReturnsOldCollateral() public {
        uint256 fresh = COLLATERAL + 1 ether;
        // The fixture's request is the loan's recorded one; this test needs a
        // fresh-pledge request instead, so cancel the fixture's first (after
        // the protocol-wide cancel cooldown).
        vm.warp(block.timestamp + 5 minutes + 1);
        vm.prank(borrower);
        OfferCancelFacet(address(diamond)).cancelOffer(taggedOfferId);
        vm.prank(borrower);
        taggedOfferId = LibTestOfferPost.poster().createOffer(address(diamond), 
            _params(LibVaipakam.OfferType.Borrower, NEW_RATE_BPS, fresh, oldLoanId),
            type(uint64).max
        );
        assertFalse(
            OfferCancelFacet(address(diamond)).getOfferDetails(taggedOfferId).refinanceCarryOver,
            "fresh-pledge request"
        );
        RefinancePayoffPermitHelper.attach(address(diamond), borrower, mockERC20, taggedOfferId);
        uint256 walletBefore = _owned(borrower, mockCollateralERC20);
        uint256 oldLenderVaultBefore = _bal(_vault(lender));

        LibTestLienRecord.follows(address(diamond), _accept());

        assertEq(
            _owned(borrower, mockCollateralERC20) - walletBefore,
            COLLATERAL,
            "old collateral returned to the borrower"
        );
        assertEq(
            MetricsFacet(address(diamond)).getEncumbered(borrower, mockCollateralERC20, 0),
            fresh,
            "only the fresh pledge stays locked"
        );
        (, uint256 claim, ) = ClaimViewFacet(address(diamond)).getClaimableAmount(oldLoanId, true);
        assertEq(_bal(_vault(lender)) - oldLenderVaultBefore, claim, "old lender paid the due");
    }

    /// @notice Old collateral that would arrive short refuses the refinance:
    ///         the holder's own step never closes the old loan on less than it
    ///         held.
    function test_FreshPledge_ShortReturnOfOldCollateral_Refused() public {
        vm.warp(block.timestamp + 5 minutes + 1);
        vm.prank(borrower);
        OfferCancelFacet(address(diamond)).cancelOffer(taggedOfferId);
        // The borrower side changes hands: its collateral has to travel.
        address holder = makeAddr("newBorrowerSide");
        uint256 token = LoanFacet(address(diamond)).getLoanDetails(oldLoanId).borrowerTokenId;
        LibTestPositionNFT.waitOutCooldown(address(diamond), token);
        LibTestPositionNFT.move(address(diamond), token, holder);
        address holderVault = _vault(holder);
        ERC20Mock(mockCollateralERC20).mint(holder, 2 * COLLATERAL);
        ERC20Mock(mockERC20).mint(holder, P);
        vm.startPrank(holder);
        ERC20(mockCollateralERC20).approve(holderVault, type(uint256).max);
        ERC20(mockCollateralERC20).approve(address(diamond), type(uint256).max);
        vm.stopPrank();
        // The limits belong to who holds the position, so the new holder sets
        // their own.
        vm.prank(holder);
        AutoLifecycleSettingsFacet(address(diamond)).setAutoRefinanceCaps(
            oldLoanId, true, 600, uint64(block.timestamp + 365 days)
        );
        // The poster acts as the offer's creator itself.
        vm.prank(holder);
        taggedOfferId = LibTestOfferPost.poster().createOffer(address(diamond),
            _params(LibVaipakam.OfferType.Borrower, NEW_RATE_BPS, COLLATERAL + 1 ether, oldLoanId),
            type(uint64).max
        );
        RefinancePayoffPermitHelper.attach(address(diamond), holder, mockERC20, taggedOfferId);
        // From now on the token keeps 1% of what leaves the old vault.
        address oldVault = _vault(borrower);
        vm.etch(mockCollateralERC20, vm.getDeployedCode("FeeOnTransferERC20Mock.sol:FeeOnTransferERC20Mock"));
        FeeOnTransferERC20Mock(mockCollateralERC20).setFeeBps(100);
        FeeOnTransferERC20Mock(mockCollateralERC20).setChargedSender(oldVault);

        _acceptExpectingRevert(
            abi.encodeWithSelector(
                IVaipakamErrors.TokenDeliveryShort.selector, mockCollateralERC20, COLLATERAL, COLLATERAL * 99 / 100
            )
        );
        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(oldLoanId).status),
            uint8(LibVaipakam.LoanStatus.Active),
            "the old loan is as it was"
        );
    }

    // ─── Sanctions: the old lender is closed out, never bricks the refinance ──

    /// @notice A flagged old lender's proceeds are parked in their existing
    ///         vault and the frozen-claimant marker is recorded; the borrower's
    ///         refinance completes.
    function test_FlaggedOldLender_ParksNotBricks_RecordsMarker() public {
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        // Resolve the old lender's vault BEFORE flagging: creating or
        // resolving a vault for a flagged address is itself refused.
        address oldLenderVault = _vault(lender);
        uint256 oldLenderVaultBefore = _bal(oldLenderVault);
        m.setFlagged(lender, true);

        _accept();

        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(oldLoanId).status),
            uint8(LibVaipakam.LoanStatus.Repaid),
            "refinance completed for a flagged old lender"
        );
        (, uint256 claim, ) = ClaimViewFacet(address(diamond)).getClaimableAmount(oldLoanId, true);
        assertEq(_bal(oldLenderVault) - oldLenderVaultBefore, claim, "proceeds parked in the old lender's vault");
        assertEq(
            TestMutatorFacet(address(diamond)).getSanctionsFrozenClaimant(oldLoanId, true),
            lender,
            "frozen old-lender claimant recorded"
        );
        assertTrue(
            ProfileFacet(address(diamond)).isSanctionsConfirmedFlagged(lender),
            "flagged holder registered"
        );
    }

    /// @notice A clean old lender records no marker.
    function test_CleanOldLender_RecordsNoMarker() public {
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        _accept();
        assertEq(
            TestMutatorFacet(address(diamond)).getSanctionsFrozenClaimant(oldLoanId, true),
            address(0),
            "no marker for a clean old lender"
        );
        assertFalse(ProfileFacet(address(diamond)).isSanctionsConfirmedFlagged(lender), "not registered");
    }

    // ─── The matcher route nets the same way ──────────────────────────

    /// @notice A matched fill pays the old lender from the standing lender
    ///         offer's funded principal; the borrower pays only the
    ///         difference and the matcher takes its initiation-fee share.
    function test_MatchedFill_NetsThePayoff() public {
        ConfigFacet(address(diamond)).setPartialFillEnabled(true);
        AdminFacet(address(diamond)).setAutoRefinanceEnabled(true);
        vm.warp(block.timestamp + 15 days);
        (uint256 interest, , uint256 lenderDue) = _expectedSettlement(15 days);
        uint256 lif = LIF;

        address standing = _provisionFundedActor("refiStandingLender", mockERC20, P);
        vm.prank(standing);
        ERC20(mockERC20).approve(_vault(standing), type(uint256).max);
        vm.prank(standing);
        uint256 lenderOfferId = LibTestOfferPost.poster().createOffer(address(diamond), 
            _params(LibVaipakam.OfferType.Lender, NEW_RATE_BPS, COLLATERAL, 0),
            type(uint64).max
        );

        uint256 oldLenderVaultBefore = _bal(_vault(lender));
        uint256 borrowerWalletBefore = _bal(borrower);
        uint256 matcherBefore = _bal(address(this));
        LibTestTiming.backdateTerms(address(diamond), lenderOfferId); // #3443
        LibTestTiming.backdateTerms(address(diamond), taggedOfferId); // #3443

        OfferMatchFacet(address(diamond)).matchOffers(lenderOfferId, taggedOfferId);

        assertEq(_bal(_vault(lender)) - oldLenderVaultBefore, lenderDue, "old lender paid the due");
        assertEq(borrowerWalletBefore - _bal(borrower), interest + lif, "borrower pays only the difference");
        assertEq(_bal(address(this)) - matcherBefore, (lif * MATCHER_BPS) / 10_000, "matcher share");
        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(oldLoanId).status),
            uint8(LibVaipakam.LoanStatus.Repaid),
            "old loan Repaid by the fill"
        );
    }

    // ─── Risk gates on the replacement ────────────────────────────────

    /// @notice Tiering off: a replacement whose health factor is under the
    ///         1.5 floor refuses the whole accept.
    function test_TieredOff_RefusesHFBelowFloor() public {
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector),
            abi.encode(uint256(14e17))
        );
        LibAcceptTerms.AcceptTerms memory t = LibAcceptTestSigner.buildTerms(
            address(diamond), newLender, taggedOfferId, true, 0
        );
        bytes memory sig = LibAcceptTestSigner.sign(address(diamond), t, newLenderPk);
        vm.prank(newLender);
        vm.expectRevert(IVaipakamErrors.HealthFactorTooLow.selector);
        OfferAcceptFacet(address(diamond)).acceptOffer(taggedOfferId, t, sig);
        vm.clearMockedCalls();
    }

    /// @notice Tiering on: the floor relaxes to 1.0, so a 1.2 health factor
    ///         completes, and 0.9 still refuses.
    function test_TieredOn_HFFloorRelaxedToOne() public {
        TestMutatorFacet(address(diamond)).setDepthTieredLtvEnabledRaw(true);
        // Both the pledged and the lent asset stand in the highest tier.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(OracleFacet.getEffectiveLiquidityTier.selector),
            abi.encode(uint8(3))
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateLTV.selector),
            abi.encode(uint256(5000))
        );
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector),
            abi.encode(uint256(9e17))
        );
        LibAcceptTerms.AcceptTerms memory t = LibAcceptTestSigner.buildTerms(
            address(diamond), newLender, taggedOfferId, true, 0
        );
        bytes memory sig = LibAcceptTestSigner.sign(address(diamond), t, newLenderPk);
        vm.prank(newLender);
        vm.expectRevert(IVaipakamErrors.HealthFactorTooLow.selector);
        OfferAcceptFacet(address(diamond)).acceptOffer(taggedOfferId, t, sig);

        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector),
            abi.encode(uint256(12e17))
        );
        _accept();
        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(oldLoanId).status),
            uint8(LibVaipakam.LoanStatus.Repaid),
            "relaxed floor admits HF 1.2"
        );
        vm.clearMockedCalls();
    }

    // ─── Entry points ─────────────────────────────────────────────────

    /// @notice Both completions are reachable only from inside the Diamond.
    function test_EntriesRefuseExternalCallers() public {
        vm.expectRevert(RefinanceFacet.OnlyDiamondInternal.selector);
        RefinanceFacet(address(diamond)).refinanceLoanFromAccept(oldLoanId, taggedOfferId);
        vm.expectRevert(RefinanceFacet.OnlyDiamondInternal.selector);
        RefinanceFacet(address(diamond)).refinanceLoanFromMatch(oldLoanId, taggedOfferId);
    }

    /// @notice The standalone completion is gone: nothing routes its selector.
    function test_StandaloneCompletionIsRetired() public {
        (bool ok, bytes memory ret) = address(diamond).call(
            abi.encodeWithSignature("refinanceLoan(uint256,uint256)", oldLoanId, taggedOfferId)
        );
        assertFalse(ok, "retired selector must not route");
        assertEq(bytes4(ret), bytes4(keccak256("FunctionDoesNotExist()")), "unrouted");
    }

    /// @notice An untagged Borrower offer is an ordinary new loan: accepting it
    ///         delivers the net principal to the borrower and leaves the old
    ///         loan alone.
    function test_UntaggedBorrowerOffer_IsAnOrdinaryLoan() public {
        vm.prank(borrower);
        uint256 plain = LibTestOfferPost.poster().createOffer(address(diamond), 
            _params(LibVaipakam.OfferType.Borrower, NEW_RATE_BPS, COLLATERAL, 0),
            type(uint64).max
        );
        uint256 walletBefore = _bal(borrower);
        _signAndAcceptOffer(newLender, newLenderPk, plain);
        assertEq(_bal(borrower) - walletBefore, P - LIF, "net principal delivered");
        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(oldLoanId).status),
            uint8(LibVaipakam.LoanStatus.Active),
            "old loan untouched"
        );
    }

    // ─── LibRefinanceNetting ──────────────────────────────────────────

    function test_Netting_PredicateIsTaggedBorrowerOffer() public {
        RefinanceNettingHarness h = new RefinanceNettingHarness();
        assertTrue(h.isRefinanceAccept(LibVaipakam.OfferType.Borrower, 7), "tagged borrower offer");
        assertFalse(h.isRefinanceAccept(LibVaipakam.OfferType.Lender, 7), "tagged lender offer");
        assertFalse(h.isRefinanceAccept(LibVaipakam.OfferType.Borrower, 0), "untagged borrower offer");
    }

    function test_Netting_TakeReturnsWhatWasParked() public {
        RefinanceNettingHarness h = new RefinanceNettingHarness();
        address a = makeAddr("nettingLender");
        address t = makeAddr("nettingAsset");
        assertEq(h.parkThenTake(5, a, t, 42, a, t), 42, "parked amount");
        (uint256 two, uint256 one) = h.parkTwoOffers(a, t);
        assertEq(two, 22, "records are per offer");
        assertEq(one, 11, "records are per offer");
    }

    /// @dev The parked net is promised to the old lender, so every free-balance
    ///      read (the withdraw guard, the Full tariff's) treats it as held until
    ///      the payoff takes it. Without this, a VPFI-principal refinance whose
    ///      new lender opted into Full could pay `C*` out of the parked net and
    ///      leave the payoff short.
    function test_Netting_ParkedAmountIsNotFree() public {
        RefinanceNettingHarness h = new RefinanceNettingHarness();
        address a = makeAddr("nettingLender");
        address t = makeAddr("nettingAsset");
        uint256[6] memory r = h.parkedAndFree(a, t, 100);
        assertEq(r[0], 33, "both parks counted");
        assertEq(r[1], 67, "parked amount hidden from free balance");
        assertEq(r[2], 22, "a take releases only its own record");
        assertEq(r[3], 78, "free balance recovers by the amount taken");
        assertEq(r[4], 0, "nothing parked after both takes");
        assertEq(r[5], 100, "free balance whole again");
        assertEq(h.parkedAndFree(a, t, 20)[1], 0, "free balance floors at zero");
    }

    function test_Netting_RefusesMissingOrMismatchedRecord() public {
        RefinanceNettingHarness h = new RefinanceNettingHarness();
        address a = makeAddr("nettingLender");
        address t = makeAddr("nettingAsset");
        address other = makeAddr("nettingOther");
        vm.expectRevert(abi.encodeWithSelector(LibRefinanceNetting.RefinanceNetPrincipalMissing.selector, 5));
        h.take(5, a, t);
        vm.expectRevert(abi.encodeWithSelector(LibRefinanceNetting.RefinanceNetPrincipalMissing.selector, 5));
        h.parkThenTake(5, a, t, 42, other, t);
        vm.expectRevert(abi.encodeWithSelector(LibRefinanceNetting.RefinanceNetPrincipalMissing.selector, 5));
        h.parkThenTake(5, a, t, 42, a, other);
        vm.expectRevert(abi.encodeWithSelector(LibRefinanceNetting.RefinanceNetPrincipalMissing.selector, 5));
        h.takeTwice(5, a, t, 42);
        vm.expectRevert(abi.encodeWithSelector(LibRefinanceNetting.RefinanceNetPrincipalAlreadyParked.selector, 5));
        h.parkTwice(5, a, t, 42);
    }

    // ─── #1558 — the payoff permit ────────────────────────────────────

    /// @dev The view's figures for the fixture request, sized to the grace end.
    function _payoff()
        internal
        view
        returns (uint256 payoffNow, uint256 payoffAtGraceEnd, uint256 shareNow, uint256 shareAtGraceEnd)
    {
        (, payoffNow, payoffAtGraceEnd, shareNow, shareAtGraceEnd, , , , , ,) = RefinancePayoffFacet(address(diamond))
            .getRefinancePayoff(oldLoanId, taggedOfferId, type(uint256).max);
    }

    /// @dev The accept the fixture lender would send, expecting `err`.
    function _acceptExpectingRevert(bytes memory err) internal {
        LibAcceptTerms.AcceptTerms memory t = LibAcceptTestSigner.buildTerms(
            address(diamond), newLender, taggedOfferId, true, 0
        );
        bytes memory sig = LibAcceptTestSigner.sign(address(diamond), t, newLenderPk);
        vm.prank(newLender);
        vm.expectRevert(err);
        OfferAcceptFacet(address(diamond)).acceptOffer(taggedOfferId, t, sig);
    }

    /// @notice The view states the wallet's share as the payoff less the
    ///         request's amount net of the initiation fee at the live rate,
    ///         and the accept pulls exactly that share: one rule for the
    ///         figure and the pull.
    function test_1558_walletShare_isThePayoffLessTheNetPrincipal() public {
        vm.warp(block.timestamp + 15 days);
        uint256 net = P - LIF;
        (uint256 payoffNow, uint256 payoffEnd, uint256 shareNow, uint256 shareEnd) = _payoff();
        assertEq(shareNow, payoffNow - net, "share now = payoff less the net principal");
        assertEq(shareEnd, payoffEnd - net, "share at grace end = payoff then less the net principal");
        assertGt(shareEnd, shareNow, "the share grows with the payoff");
        // A request about to be posted (no stored offer) is sized as one for
        // the outstanding principal, which is what the fixture request asks.
        (, , , uint256 unpostedShare, , , , , , ,) = RefinancePayoffFacet(address(diamond))
            .getRefinancePayoff(oldLoanId, 0, 0);
        assertEq(unpostedShare, shareNow, "an unposted request is sized for the outstanding principal");

        _accept();
        (, uint256 pulled) = MockPermit2(LibPermit2.PERMIT2).lastTransferDetails();
        assertEq(pulled, shareNow, "the accept pulls exactly the share the view stated");
    }

    /// @notice Without a permit the refinance accept is refused by name.
    function test_1558_accept_refusedWithoutAPermit() public {
        vm.prank(borrower);
        RefinancePayoffFacet(address(diamond)).clearRefinancePayoffPermit(taggedOfferId);
        _acceptExpectingRevert(
            abi.encodeWithSelector(LibRefinancePayoff.RefinancePayoffPermitMissing.selector, taggedOfferId)
        );
    }

    /// @notice An expired permit refuses the refinance accept by name.
    function test_1558_accept_refusedOnAnExpiredPermit() public {
        uint256 deadline = block.timestamp + 1 hours;
        vm.prank(borrower);
        RefinancePayoffFacet(address(diamond)).setRefinancePayoffPermit(
            taggedOfferId, type(uint256).max, 7, deadline, hex"01"
        );
        vm.warp(deadline + 1);
        _acceptExpectingRevert(
            abi.encodeWithSelector(
                LibRefinancePayoff.RefinancePayoffPermitExpired.selector, taggedOfferId, deadline
            )
        );
    }

    /// @notice Only the creator of a borrower offer may attach a permit, and
    ///         the permit must carry an amount, a live deadline and a signature.
    function test_1558_setPermit_refusals() public {
        vm.prank(newLender);
        vm.expectRevert(
            abi.encodeWithSelector(LibRefinancePayoff.RefinancePayoffNotRequestCreator.selector, taggedOfferId)
        );
        RefinancePayoffFacet(address(diamond)).setRefinancePayoffPermit(
            taggedOfferId, 1 ether, 1, block.timestamp + 1, hex"01"
        );
        vm.startPrank(borrower);
        vm.expectRevert(LibRefinancePayoff.RefinancePayoffPermitInvalid.selector);
        RefinancePayoffFacet(address(diamond)).setRefinancePayoffPermit(
            taggedOfferId, 0, 1, block.timestamp + 1, hex"01"
        );
        vm.expectRevert(LibRefinancePayoff.RefinancePayoffPermitInvalid.selector);
        RefinancePayoffFacet(address(diamond)).setRefinancePayoffPermit(
            taggedOfferId, 1 ether, 1, block.timestamp - 1, hex"01"
        );
        vm.expectRevert(LibRefinancePayoff.RefinancePayoffPermitInvalid.selector);
        RefinancePayoffFacet(address(diamond)).setRefinancePayoffPermit(
            taggedOfferId, 1 ether, 1, block.timestamp + 1, ""
        );
        vm.stopPrank();
        // Clearing is the signer's alone.
        vm.prank(newLender);
        vm.expectRevert(
            abi.encodeWithSelector(LibRefinancePayoff.RefinancePayoffNotRequestCreator.selector, taggedOfferId)
        );
        RefinancePayoffFacet(address(diamond)).clearRefinancePayoffPermit(taggedOfferId);
    }

    /// @notice Against Uniswap's REAL Permit2: a permit signed the way a
    ///         wallet signs it, for exactly the wallet's share at grace end,
    ///         pays the refinance, Permit2 burns its nonce, and the borrower's
    ///         Diamond allowance is never used.
    function test_1558_realPermit2_signedPermitPaysTheShare_andBurnsTheNonce() public {
        RefinancePayoffPermitHelper.installReal();
        vm.warp(block.timestamp + 5 days);
        (, , , uint256 shareEnd) = _payoff();
        uint256 nonce = 0x1558 << 8 | 3;
        RefinancePayoffPermitHelper.attachSigned(
            address(diamond), borrowerPk, mockERC20, oldLoanId, taggedOfferId,
            shareEnd, nonce, block.timestamp + 1 days
        );
        (, , , , , , , , , bool spentBefore,) = RefinancePayoffFacet(address(diamond))
            .getRefinancePayoff(oldLoanId, taggedOfferId, type(uint256).max);
        assertFalse(spentBefore, "the nonce is live while the permit is attached");

        _accept();

        assertEq(
            uint8(LoanFacet(address(diamond)).getLoanDetails(oldLoanId).status),
            uint8(LibVaipakam.LoanStatus.Repaid),
            "the old loan is paid off"
        );
        uint256 word = ISignatureTransfer(LibPermit2.PERMIT2).nonceBitmap(borrower, nonce >> 8);
        assertEq((word >> (nonce & 0xff)) & 1, 1, "Permit2 burned the nonce");
        assertEq(ERC20(mockERC20).allowance(borrower, address(diamond)), 0, "no Diamond allowance");
    }

    /// @notice Against the real Permit2, a permit signed for ANOTHER loan
    ///         cannot pay this refinance: the witness is part of the digest.
    function test_1558_realPermit2_permitForAnotherLoan_isRefused() public {
        RefinancePayoffPermitHelper.installReal();
        RefinancePayoffPermitHelper.attachSigned(
            address(diamond), borrowerPk, mockERC20, oldLoanId + 1, taggedOfferId,
            type(uint256).max, 11, block.timestamp + 1 days
        );
        _acceptExpectingRevert(abi.encodeWithSignature("InvalidSigner()"));
    }

    /// @notice The view's figures at the end of grace are what a refinance at
    ///         that moment pays.
    function test_1558_figuresAtGraceEnd_areWhatARefinanceThenPays() public {
        (, uint256 payoffEnd, , uint256 shareEnd) = _payoff();
        (, , , uint256 graceEnd) = LoanClockFacet(address(diamond)).getLoanDeadlines(oldLoanId);
        vm.warp(graceEnd);
        (uint256 payoffThen, , uint256 shareThen, ) = _payoff();
        assertEq(payoffThen, payoffEnd, "the payoff bound is the payoff at grace end");
        assertEq(shareThen, shareEnd, "the share bound is the share at grace end");
    }

    /// @notice `by` sizes the figures for the moment the caller names: a
    ///         moment inside grace reads what a refinance then pays, a moment
    ///         already past reads today's, and a moment past the grace end
    ///         reads the grace end.
    function test_1558_by_isTheNamedMoment() public {
        (, , , uint256 graceEnd) = LoanClockFacet(address(diamond)).getLoanDeadlines(oldLoanId);
        uint256 mid = graceEnd - 1 days;
        (, , , uint256 shareNow_, uint256 shareMid, , , , , ,) = RefinancePayoffFacet(address(diamond))
            .getRefinancePayoff(oldLoanId, taggedOfferId, mid);
        (, , , , uint256 sharePast, , , , , ,) = RefinancePayoffFacet(address(diamond))
            .getRefinancePayoff(oldLoanId, taggedOfferId, 0);
        assertEq(sharePast, shareNow_, "a moment already past reads today's share");
        (, , , , uint256 shareLate, , , , , ,) = RefinancePayoffFacet(address(diamond))
            .getRefinancePayoff(oldLoanId, taggedOfferId, graceEnd + 30 days);
        (, , , uint256 shareEnd) = _payoff();
        assertEq(shareLate, shareEnd, "past the grace end reads the grace end");
        assertGt(shareEnd, shareMid, "the late fee still grows inside grace");
        vm.warp(mid);
        (, , uint256 shareThen, ) = _payoff();
        assertEq(shareThen, shareMid, "the figure is what a refinance at that moment pays");
    }

    /// @dev The refinance names who is owed the old loan's payoff, the holder
    ///      of its lender position, and beside it the lender its record names.
    function test_refinanced_namesThePositionsHolderAndTheStoredLender() public {
        uint256 lenderToken = LoanFacet(address(diamond)).getLoanDetails(oldLoanId).lenderTokenId;
        address holder = makeAddr("oldLenderHolder");
        LibTestPositionNFT.move(address(diamond), lenderToken, holder);
        vm.recordLogs();
        _accept();
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 seen;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] != RefinanceFacet.LoanRefinanced.selector) continue;
            ++seen;
            (address oldLender,,, address stored) = abi.decode(logs[i].data, (address, address, uint8, address));
            assertEq(oldLender, holder, "the holder is owed the payoff");
            assertEq(stored, LoanFacet(address(diamond)).getLoanDetails(oldLoanId).lender, "the record's lender");
        }
        assertEq(seen, 1);
    }

    /// @dev When Permit2 gives no answer, the read says so instead of saying
    ///      the nonce is unspent.
    function test_payoffRead_saysWhenTheNonceCannotBeRead() public {
        (,,,,,,,,,, bool known) =
            RefinancePayoffFacet(address(diamond)).getRefinancePayoff(oldLoanId, taggedOfferId, 0);
        vm.etch(LibPermit2.PERMIT2, "");
        (,,,,, address signer,,,, bool spent, bool knownAfter) =
            RefinancePayoffFacet(address(diamond)).getRefinancePayoff(oldLoanId, taggedOfferId, 0);
        assertTrue(signer != address(0), "fixture-live: a permit is attached");
        assertTrue(known, "read before");
        assertFalse(knownAfter, "not readable now");
        assertFalse(spent, "and the other answer says nothing");
    }
}
