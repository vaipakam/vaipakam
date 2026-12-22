// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {RiskFacetTest} from "./RiskFacetTest.t.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferAcceptFacet} from "../src/facets/OfferAcceptFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {RiskFacet} from "../src/facets/RiskFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibSwap} from "../src/libraries/LibSwap.sol";
import {OracleFacet} from "../src/facets/OracleFacet.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {LibAcceptTerms} from "../src/libraries/LibAcceptTerms.sol";
import {LibAcceptTestSigner} from "./helpers/LibAcceptTestSigner.sol";
import {defaultAdapterCalls} from "./helpers/AdapterCallHelpers.sol";
import {MockVaultWithdraw} from "./helpers/MockVaultWithdraw.sol";
import {liquidationQuote} from "./helpers/ForcedSaleQuote.sol";
import {LibTestPriceGuard} from "./helpers/LibTestPriceGuard.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";

/// @dev #3929 — a "screen" whose answer is not a bool.
contract NonBoolScreen {
    function isSanctioned(address) external pure returns (uint256) {
        return 2;
    }
}
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

/**
 * @title SanctionsOracleTest
 * @notice Phase 4.3 — address-level sanctions screening. Verifies:
 *           - Gate disabled (oracle = 0x0): pass-through.
 *           - Gate enabled + clean addresses: createOffer + acceptOffer succeed.
 *           - Gate enabled + sanctioned caller: createOffer reverts.
 *           - Gate enabled + sanctioned acceptor: acceptOffer reverts.
 *           - Gate enabled + creator sanctioned AFTER posting: acceptOffer
 *             still reverts (protects the acceptor from inheriting a tainted
 *             counterparty).
 *           - Oracle outage (read revert): wrapper fail-opens so the
 *             protocol isn't bricked on infra failure.
 *           - Admin gating on setSanctionsOracle.
 */
contract SanctionsOracleTest is RiskFacetTest {
    address internal sanctionedWallet = makeAddr("sanctioned");
    address internal attacker = makeAddr("attacker-nonowner");

    /// @dev Parent `RiskFacetTest.setUp` isn't marked virtual, so we can't
    ///      override. Instead, each test that needs the sanctions oracle
    ///      calls `_installSanctions()` first — cheap (one contract
    ///      deploy) and keeps the setup explicit per case.
    function _installSanctions() internal returns (MockSanctionsList m) {
        m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
    }

    // ─── Admin gating ──────────────────────────────────────────────────────

    /// @dev #3974: the marker configure and launch read before a list with an
    ///      outside screen may be set. True on code that carries the strict rule.
    function test_marker_StrictOpeningScreenReadsTrue() public view {
        assertTrue(ProfileFacet(address(diamond)).sanctionsOpeningScreenStrict());
    }


    function test_setSanctionsOracle_NonOwnerReverts() public {
        MockSanctionsList m = new MockSanctionsList();
        vm.prank(attacker);
        vm.expectRevert();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
    }

    function test_setSanctionsOracle_OwnerCanSetAndClear() public {
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        assertEq(
            ProfileFacet(address(diamond)).getSanctionsOracle(),
            address(m)
        );
        ProfileFacet(address(diamond)).setSanctionsOracle(address(0));
        assertEq(
            ProfileFacet(address(diamond)).getSanctionsOracle(),
            address(0)
        );
    }

    // ─── Oracle disabled: pass-through ─────────────────────────────────────

    function test_OracleZero_EveryoneClean() public {
        // No oracle installed — isSanctionedAddress returns false for all.
        assertFalse(
            ProfileFacet(address(diamond)).isSanctionedAddress(sanctionedWallet)
        );
        assertFalse(
            ProfileFacet(address(diamond)).isSanctionedAddress(lender)
        );
    }

    function test_OracleZero_CreateOfferPasses() public {
        // The inherited fixture's createAndAcceptOffer path exercises both
        // createOffer and acceptOffer with the default (zero) oracle —
        // any revert would fail the call chain and the test.
        uint256 loanId = createAndAcceptOffer();
        assertGt(loanId, 0);
    }

    // ─── Oracle enabled: isSanctionedAddress contract ──────────────────────

    function test_isSanctionedAddress_TrueForFlagged() public {
        MockSanctionsList m = _installSanctions();
        m.setFlagged(sanctionedWallet, true);
        assertTrue(
            ProfileFacet(address(diamond)).isSanctionedAddress(sanctionedWallet)
        );
        assertFalse(
            ProfileFacet(address(diamond)).isSanctionedAddress(lender)
        );
    }

    function test_isSanctionedAddress_FailOpenOnOracleRevert() public {
        // Outage scenario — the read reverts. The wrapper's try/catch must
        // return false rather than propagating the failure and bricking
        // every subsequent interaction. Intentional fail-open semantics;
        // see the natspec on `LibVaipakam.isSanctionedAddress`.
        MockSanctionsList m = _installSanctions();
        m.setFlagged(sanctionedWallet, true);
        m.setRevertOnRead(true);
        assertFalse(
            ProfileFacet(address(diamond)).isSanctionedAddress(sanctionedWallet)
        );
    }

    // ─── createOffer enforcement ───────────────────────────────────────────

    function test_createOffer_RevertsWhenCallerSanctioned() public {
        MockSanctionsList m = _installSanctions();
        m.setFlagged(lender, true);

        vm.prank(lender);
        vm.expectRevert(
            abi.encodeWithSelector(
                ProfileFacet.SanctionedAddress.selector,
                lender
            )
        );
        LibTestOfferPost.poster().createOffer(address(diamond), _buildLenderOfferParams(), type(uint64).max);
    }

    // ─── acceptOffer enforcement ───────────────────────────────────────────

    function test_acceptOffer_RevertsWhenAcceptorSanctioned() public {
        // Step 1: clean creator posts an offer.
        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            _buildLenderOfferParams(),
            type(uint64).max
        );

        // Step 2: install oracle + flag the borrower.
        MockSanctionsList m = _installSanctions();
        m.setFlagged(borrower, true);

        // Build + sign FIRST so the helper's diamond view-calls don't consume
        // the expectRevert; the sanctioned-acceptor gate then fires.
        LibAcceptTerms.AcceptTerms memory _t = LibAcceptTestSigner.buildTerms(
            address(diamond), borrower, offerId, true, 0
        );
        bytes memory _sig =
            LibAcceptTestSigner.sign(address(diamond), _t, borrowerPk);
        vm.expectRevert(
            abi.encodeWithSelector(
                ProfileFacet.SanctionedAddress.selector,
                borrower
            )
        );
        vm.prank(borrower);
        OfferAcceptFacet(address(diamond)).acceptOffer(offerId, _t, _sig);
    }

    /// @dev Post a clean lender offer, then accept it as `who` with the list
    ///      flagging `who` (or unreadable), expecting exactly `refusal`.
    function _acceptRefused(address who, uint256 pk, bool unreadable, bytes memory refusal) internal {
        vm.prank(lender);
        uint256 offerId =
            LibTestOfferPost.poster().createOffer(address(diamond), _buildLenderOfferParams(), type(uint64).max);
        LibAcceptTerms.AcceptTerms memory t = LibAcceptTestSigner.buildTerms(address(diamond), who, offerId, true, 0);
        bytes memory sig = LibAcceptTestSigner.sign(address(diamond), t, pk);
        MockSanctionsList m = _installSanctions();
        if (unreadable) m.setRevertOnRead(true);
        else m.setFlagged(who, true);
        vm.expectRevert(refusal);
        vm.prank(who);
        OfferAcceptFacet(address(diamond)).acceptOffer(offerId, t, sig);
    }

    function _vaultOf(address who) internal view returns (address) {
        return VaultFactoryFacet(address(diamond)).getUserVaultAddress(who);
    }

    /// @notice A listed acceptor that already has a vault is refused by name.
    function test_acceptOffer_listedAcceptorWithAVault_refusedByName() public {
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(borrower);
        assertTrue(_vaultOf(borrower) != address(0), "the case needs a vault");
        _acceptRefused(
            borrower, borrowerPk, false, abi.encodeWithSelector(ProfileFacet.SanctionedAddress.selector, borrower)
        );
    }

    /// @notice A listed acceptor with no vault gets the same refusal, and no
    ///         vault is created for it.
    function test_acceptOffer_listedAcceptorWithoutAVault_refusedByName() public {
        (address fresh, uint256 pk) = makeAddrAndKey("listed-acceptor-no-vault");
        assertEq(_vaultOf(fresh), address(0), "the case needs no vault");
        _acceptRefused(fresh, pk, false, abi.encodeWithSelector(ProfileFacet.SanctionedAddress.selector, fresh));
        assertEq(_vaultOf(fresh), address(0), "no vault for a listed wallet");
    }

    /// @notice While the list cannot be read, an accept is refused as such.
    function test_acceptOffer_listUnreadable_refusedAsUnavailable() public {
        _acceptRefused(
            borrower, borrowerPk, true, abi.encodeWithSelector(IVaipakamErrors.SanctionsOracleUnavailable.selector)
        );
    }

    function test_acceptOffer_RevertsWhenCreatorSanctionedAfterPosting() public {
        // Edge case: creator was clean at `createOffer` time but is flagged
        // before anyone accepts. The accept call must still revert so the
        // acceptor doesn't unwittingly pair with a now-tainted counterparty.
        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), 
            _buildLenderOfferParams(),
            type(uint64).max
        );

        MockSanctionsList m = _installSanctions();
        m.setFlagged(lender, true);

        // Build + sign FIRST so the helper's diamond view-calls don't consume
        // the expectRevert; the sanctioned-creator gate then fires.
        LibAcceptTerms.AcceptTerms memory _t = LibAcceptTestSigner.buildTerms(
            address(diamond), borrower, offerId, true, 0
        );
        bytes memory _sig =
            LibAcceptTestSigner.sign(address(diamond), _t, borrowerPk);
        vm.expectRevert(
            abi.encodeWithSelector(
                ProfileFacet.SanctionedAddress.selector,
                lender
            )
        );
        vm.prank(borrower);
        OfferAcceptFacet(address(diamond)).acceptOffer(offerId, _t, _sig);
    }

    // ─── Tier-1 enforcement at non-OfferFacet entry points ────────────────
    //
    // OfferCreateFacet.createOffer / acceptOffer were already gated; tests for
    // those live above. This block covers the additional Tier-1 sites
    // added per the post-audit hardening pass:
    //   - VaultFactoryFacet.getOrCreateUserVault
    //   - ClaimFacet.claimAsLender / claimAsBorrower
    //   - VPFIDiscountFacet.depositVPFIToVault / withdrawVPFIFromVault
    //   - RiskFacet.triggerLiquidation (msg.sender = liquidator)
    // Plus a positive end-to-end test that exercises the Tier-2 ALLOW
    // carve-out: a sanctioned BORROWER can still call repay so the
    // unsanctioned lender is made whole.

    /// @custom:spec VLT-202 functional vault.not-created.create.flagged-first-owner
    function test_getOrCreateUserVault_RevertsWhenSanctioned() public {
        MockSanctionsList m = _installSanctions();
        m.setFlagged(sanctionedWallet, true);

        vm.expectRevert(
            abi.encodeWithSelector(
                LibVaipakam.SanctionedAddress.selector,
                sanctionedWallet
            )
        );
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(
            sanctionedWallet
        );
        // Nothing changed: the flagged wallet still has no vault.
        assertEq(
            VaultFactoryFacet(address(diamond)).getUserVaultAddress(sanctionedWallet),
            address(0),
            "no vault was created"
        );
    }

    /// @custom:spec PLT-060 functional flagged-holder
    function test_claimAsLender_RevertsWhenSanctioned() public {
        MockSanctionsList m = _installSanctions();
        // Build the loan first while everyone is clean, then mark
        // the lender as sanctioned. This mirrors the realistic flow:
        // a wallet gets added to the SDN list AFTER it's already
        // mid-loan. Tier-1 must still block the funds-receipt path.
        uint256 loanId = createAndAcceptOffer();
        m.setFlagged(lender, true);

        vm.prank(lender);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibVaipakam.SanctionedAddress.selector,
                lender
            )
        );
        ClaimFacet(address(diamond)).claimAsLender(loanId);
    }

    function test_claimAsBorrower_RevertsWhenSanctioned() public {
        MockSanctionsList m = _installSanctions();
        uint256 loanId = createAndAcceptOffer();
        m.setFlagged(borrower, true);

        vm.prank(borrower);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibVaipakam.SanctionedAddress.selector,
                borrower
            )
        );
        ClaimFacet(address(diamond)).claimAsBorrower(loanId);
    }

    // NOTE: `test_buyVPFI_RevertsWhenSanctioned` +
    // `test_withdrawVPFIFromVault_RevertsWhenSanctioned` are NOT
    // here because `SetupTest` doesn't cut the VPFIDiscountFacet
    // selectors into the test diamond — calls to those routes return
    // `FunctionDoesNotExist`, not the sanctions revert. The contract
    // gates on `depositVPFIToVault*` /
    // `withdrawVPFIFromVault` are still in place (see
    // `VPFIDiscountFacet.sol` for the `_assertNotSanctioned` calls);
    // their regression coverage belongs in `VPFIDiscountFacetTest.t.sol`
    // alongside the rest of that facet's test fixture. Tracked for the
    // next pass; not blocking the present batch.

    /// @custom:spec PLT-060 functional flagged-liquidator
    function test_triggerLiquidation_RevertsWhenSanctionedLiquidator() public {
        MockSanctionsList m = _installSanctions();
        uint256 loanId = createAndAcceptOffer();
        m.setFlagged(sanctionedWallet, true);

        LibSwap.AdapterCall[] memory empty = new LibSwap.AdapterCall[](0);
        uint256 sellQuote = liquidationQuote(address(diamond), loanId);
        vm.prank(sanctionedWallet);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibVaipakam.SanctionedAddress.selector,
                sanctionedWallet
            )
        );
        RiskFacet(address(diamond)).triggerLiquidation(loanId, sellQuote, empty);
    }

    // ─── Tier-2 ALLOW carve-out (the "lender recovers" invariant) ─────────
    //
    // The Tier-2 carve-outs are what make sanctioned-counterparty
    // recovery work. If we accidentally regressed `repay` into Tier-1,
    // an unsanctioned lender could be stranded when their borrower
    // gets flagged after loan-init. This test pins the invariant.

    /// @custom:spec PLT-061 functional running
    function test_SanctionedBorrower_CanStillRepay_LenderRecovers() public {
        MockSanctionsList m = _installSanctions();
        uint256 loanId = createAndAcceptOffer();
        // Borrower flagged AFTER loan-init.
        m.setFlagged(borrower, true);

        // Tier-2 ALLOW: sanctioned borrower can still repay (closes
        // exposure to the sanctioned party). Repaying does not revert
        // even though `borrower` is now flagged.
        LibVaipakam.Loan memory loan =
            LoanFacet(address(diamond)).getLoanDetails(loanId);
        // Borrower needs principal + interest worth of lending asset.
        // Round-up bias to cover any rounding in interest accrual.
        uint256 owed = loan.principal + (loan.principal * 1000) / 10000;
        ERC20Mock(loan.principalAsset).mint(borrower, owed);
        vm.prank(borrower);
        ERC20Mock(loan.principalAsset).approve(address(diamond), owed);

        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(loanId);

        // Lender (unsanctioned) can claim the principal+interest:
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        // Loan is now Settled — proves the recovery flow ran end-to-end
        // even though the counterparty was sanctioned mid-loan.
    }

    /// @notice #821 — when the LENDER is flagged after loan-init, full repay must
    ///         still COMPLETE (vault-lock: the proceeds land in the lender's own
    ///         vault, not bricking the close-out) but the lender's claim is
    ///         FROZEN until the sanction clears, then succeeds. Proves the two
    ///         halves compose: deposit-in (exemption) + freeze-on-claim
    ///         (stored-owner screen).
    /// @custom:spec PLT-062 functional
    function test_SanctionedLender_RepayLocksProceeds_ClaimFreezesUntilCleared() public {
        MockSanctionsList m = _installSanctions();
        uint256 loanId = createAndAcceptOffer();
        m.setFlagged(lender, true); // lender flagged AFTER loan-init

        LibVaipakam.Loan memory loan =
            LoanFacet(address(diamond)).getLoanDetails(loanId);
        uint256 owed = loan.principal + (loan.principal * 1000) / 10000;
        ERC20Mock(loan.principalAsset).mint(borrower, owed);
        vm.prank(borrower);
        ERC20Mock(loan.principalAsset).approve(address(diamond), owed);

        // Vault-lock IN: repay completes despite the flagged stored lender —
        // previously the receiving-vault screen would have reverted (bricked).
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(loanId);

        // Freeze: the flagged lender's proceeds are locked — claim reverts.
        vm.prank(lender);
        vm.expectRevert(
            abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, lender)
        );
        ClaimFacet(address(diamond)).claimAsLender(loanId);

        // Sanction lifted ⇒ the preserved proceeds become claimable.
        m.setFlagged(lender, false);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
    }

    // The freeze-at-source position-NFT transfer restriction is unit-tested in
    // `VaipakamNFTFacetTest` (that fixture cuts the `transferFrom` selector; the
    // RiskFacetTest harness this contract extends does not).

    // ─── Helpers ───────────────────────────────────────────────────────────

    function _buildLenderOfferParams()
        internal
        view
        returns (LibVaipakam.CreateOfferParams memory)
    {
        return LibVaipakam.CreateOfferParams({
            integrator: address(0),
            lifecycleFlex: 0,
            offerType: LibVaipakam.OfferType.Lender,
            lendingAsset: mockERC20,
            amount: 1000 ether,
            interestRateBps: 500,
            collateralAsset: mockCollateralERC20,
            collateralAmount: 1800 ether,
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
            amountMax: 1000 ether,
            interestRateBpsMax: 500,
            collateralAmountMax: 1800 ether,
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

    // ─── Partial-liquidation sanctions gate ────────────────────────────────
    //
    // Mirrors the existing triggerLiquidation sanctions coverage but
    // for the partial path. Tier-1 gate: the dynamic liquidator bonus
    // flows to `msg.sender`, so receipt by a flagged wallet is blocked.
    // Unflagged callers can still call — the protocol isn't denied
    // liquidation, just denied to sanctioned bots/liquidators.

    /// @dev When the sanctions oracle flags the partial-liq caller, the
    ///      function reverts {LibVaipakam.SanctionedAddress} BEFORE any
    ///      collateral withdraw or swap — same first-line gate as
    ///      triggerLiquidation.
    /// @custom:spec PLT-060 functional flagged-liquidator
    function testPartialLiq_SanctionedCallerReverts() public {
        uint256 loanId = createAndAcceptOffer();
        MockSanctionsList m = _installSanctions();

        // Flag address(this) — the default test caller.
        m.setFlagged(address(this), true);

        // Mock HF < 1 so we'd otherwise pass that gate.
        vm.mockCall(
            address(diamond),
            abi.encodeWithSelector(RiskFacet.calculateHealthFactor.selector, loanId),
            abi.encode(uint256(1e18) - 1)
        );

        vm.expectRevert(
            abi.encodeWithSelector(
                ProfileFacet.SanctionedAddress.selector,
                address(this)
            )
        );
        RiskFacet(address(diamond)).triggerPartialLiquidation(
            loanId,
            5_000,
            defaultAdapterCalls()
        );

        vm.clearMockedCalls();
    }

    /// @dev Negative control: an UNflagged caller passes the sanctions
    ///      gate cleanly even when the oracle is installed. Confirms
    ///      the gate is selective (Tier-1 = receipt blocked for flagged
    ///      addresses only) — not a universal kill-switch.
    function testPartialLiq_UnflaggedCallerPassesSanctionsGate() public {
        uint256 loanId = createAndAcceptOffer();
        MockSanctionsList m = _installSanctions();
        // Flag someone ELSE so the oracle is non-trivial.
        m.setFlagged(sanctionedWallet, true);

        // Drop collateral price so the position is DEEP-underwater (HF well
        // below the #395 deep-underwater threshold of 9500 bps / 0.95), which
        // waives the over-liquidation ceiling and lets this aggressive 5000-bps
        // slice through. At the prior 0.65 price HF was ≈0.9945 — only barely
        // underwater — so the #395 guard correctly rejected the 5000 slice as
        // over-liquidating (this test predates that guard). 0.60 → HF≈0.92 with
        // collateral value still above the debt, so the partial is mechanically
        // sound and the sanctions-gate behaviour under test is unchanged.
        vm.mockCall(
            LibTestPriceGuard.guardOf(address(diamond)),
            abi.encodeWithSelector(
                OracleFacet.getAssetPrice.selector,
                mockCollateralERC20
            ),
            abi.encode(0.60e8, 8)
        );
        MockVaultWithdraw.deliversAll(address(diamond));
        deal(mockCollateralERC20, address(diamond), 1800 ether);
        deal(mockERC20, address(diamond), 5_000 ether);

        // address(this) is NOT flagged → passes sanctions gate. The
        // call should complete and leave the loan Active with a
        // mutated collateral/principal pair.
        RiskFacet(address(diamond)).triggerPartialLiquidation(
            loanId,
            5_000,
            defaultAdapterCalls()
        );

        LibVaipakam.Loan memory loanAfter = LoanFacet(address(diamond))
            .getLoanDetails(loanId);
        assertEq(uint8(loanAfter.status), uint8(LibVaipakam.LoanStatus.Active));
        assertLt(loanAfter.collateralAmount, 1800 ether);
        assertLt(loanAfter.principal, 1000 ether);

        vm.clearMockedCalls();
    }

    // ─── #3929 — the setter refuses a screen that cannot answer ────────────

    function test_setSanctionsOracle_RefusesAddressWithoutCode() public {
        address eoa = makeAddr("not-a-contract");
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.SanctionsOracleInvalid.selector, eoa));
        ProfileFacet(address(diamond)).setSanctionsOracle(eoa);
    }

    function test_setSanctionsOracle_RefusesContractThatReverts() public {
        MockSanctionsList m = new MockSanctionsList();
        m.setRevertOnRead(true);
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.SanctionsOracleInvalid.selector, address(m)));
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
    }

    function test_setSanctionsOracle_RefusesNonBoolAnswer() public {
        NonBoolScreen bad = new NonBoolScreen();
        vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.SanctionsOracleInvalid.selector, address(bad)));
        ProfileFacet(address(diamond)).setSanctionsOracle(address(bad));
        assertEq(ProfileFacet(address(diamond)).getSanctionsOracle(), address(0), "nothing changed");
    }

    // ─── PLT-065 — the strict opening screen while the screen is unreadable ─

    function test_outage_RefusesNewOffer() public {
        MockSanctionsList m = _installSanctions();
        m.setRevertOnRead(true);
        vm.prank(lender);
        vm.expectRevert(IVaipakamErrors.SanctionsOracleUnavailable.selector);
        LibTestOfferPost.poster().createOffer(address(diamond), _buildLenderOfferParams(), type(uint64).max);
    }

    function test_outage_RefusesAccept() public {
        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), _buildLenderOfferParams(), type(uint64).max);
        MockSanctionsList m = _installSanctions();
        LibAcceptTerms.AcceptTerms memory _t = LibAcceptTestSigner.buildTerms(
            address(diamond), borrower, offerId, true, 0
        );
        bytes memory _sig = LibAcceptTestSigner.sign(address(diamond), _t, borrowerPk);
        m.setRevertOnRead(true);
        vm.expectRevert(IVaipakamErrors.SanctionsOracleUnavailable.selector);
        vm.prank(borrower);
        OfferAcceptFacet(address(diamond)).acceptOffer(offerId, _t, _sig);
    }

    /// @dev Close-outs and collections stay open: repay, then the lender's claim.
    function test_outage_RepayAndClaimStayOpen() public {
        MockSanctionsList m = _installSanctions();
        uint256 loanId = createAndAcceptOffer();
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        uint256 owed = loan.principal + (loan.principal * 1000) / 10000;
        ERC20Mock(loan.principalAsset).mint(borrower, owed);
        vm.prank(borrower);
        ERC20Mock(loan.principalAsset).approve(address(diamond), owed);
        m.setRevertOnRead(true);
        vm.prank(borrower);
        RepayFacet(address(diamond)).repayLoan(loanId);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
    }

    /// @dev An unset screen checks nothing: an opening step passes.
    function test_unsetScreen_OpeningPasses() public {
        vm.prank(lender);
        LibTestOfferPost.poster().createOffer(address(diamond), _buildLenderOfferParams(), type(uint64).max);
    }

    // ─── PLT-065, PLT-067 — which steps ask which list ──────────────────────

    function _repay(uint256 loanId) internal {
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(loanId);
        uint256 owed = loan.principal + (loan.principal * 1000) / 10000;
        ERC20Mock(loan.principalAsset).mint(borrower, owed);
        vm.startPrank(borrower);
        ERC20Mock(loan.principalAsset).approve(address(diamond), owed);
        RepayFacet(address(diamond)).repayLoan(loanId);
        vm.stopPrank();
    }

    function _status(address who) internal view returns (LibVaipakam.SanctionsRead) {
        return ProfileFacet(address(diamond)).sanctionsStatus(who);
    }

    function _opening(address who) internal view returns (LibVaipakam.SanctionsRead) {
        return ProfileFacet(address(diamond)).openingSanctionsStatus(who);
    }

    /// @dev A flag only the second screen gives refuses an opening step, by
    ///      name; a payment and a collection read the own list, which is clean,
    ///      and it is never recorded as a confirmed flag.
    function test_secondScreenFlag_RefusesOnlyOpenings() public {
        MockSanctionsList m = _installSanctions();
        uint256 loanId = createAndAcceptOffer();
        m.setSecondFlagged(lender, true);
        m.setSecondFlagged(borrower, true);
        assertEq(uint8(_opening(lender)), uint8(LibVaipakam.SanctionsRead.Flagged));
        assertEq(uint8(_status(lender)), uint8(LibVaipakam.SanctionsRead.Clean));
        assertFalse(ProfileFacet(address(diamond)).isRecipientBarred(lender));
        assertFalse(ProfileFacet(address(diamond)).isSanctionedAddress(lender));

        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, lender));
        LibTestOfferPost.poster().createOffer(address(diamond), _buildLenderOfferParams(), type(uint64).max);

        ProfileFacet(address(diamond)).refreshSanctionsFlag(lender);
        assertFalse(ProfileFacet(address(diamond)).isSanctionsConfirmedFlagged(lender), "no confirmed flag");
        _repay(loanId);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
    }

    /// @dev A second screen that cannot be read refuses an opening step; every
    ///      other step reads the own list, which answers.
    function test_secondScreenOutage_RefusesOnlyOpenings() public {
        MockSanctionsList m = _installSanctions();
        uint256 loanId = createAndAcceptOffer();
        m.setSecondReverts(true);
        assertEq(uint8(_opening(lender)), uint8(LibVaipakam.SanctionsRead.Unavailable));
        assertEq(uint8(_status(lender)), uint8(LibVaipakam.SanctionsRead.Clean));

        vm.prank(lender);
        vm.expectRevert(IVaipakamErrors.SanctionsOracleUnavailable.selector);
        LibTestOfferPost.poster().createOffer(address(diamond), _buildLenderOfferParams(), type(uint64).max);

        ProfileFacet(address(diamond)).refreshSanctionsFlag(lender); // the own list answers
        _repay(loanId);
        vm.prank(lender);
        ClaimFacet(address(diamond)).claimAsLender(loanId);
    }

    /// @dev The own list's flag refuses both kinds of step, whatever the second
    ///      screen does.
    function test_ownListFlag_RefusesBoth() public {
        MockSanctionsList m = _installSanctions();
        m.setSecondReverts(true);
        m.setFlagged(sanctionedWallet, true);
        assertEq(uint8(_opening(sanctionedWallet)), uint8(LibVaipakam.SanctionsRead.Flagged));
        assertEq(uint8(_status(sanctionedWallet)), uint8(LibVaipakam.SanctionsRead.Flagged));
    }

    /// @dev An answer that is not one word holding 0 or 1, or that does not
    ///      come within the gas a read may spend, reads as unavailable: an
    ///      opening step is refused, a payment and a collection go on.
    function test_answerThatIsNoBoolean_ReadsUnavailable() public {
        MockSanctionsList m = _installSanctions();
        uint256 loanId = createAndAcceptOffer();
        uint256 snap = vm.snapshotState();
        for (uint8 shape = 1; shape <= 5; ++shape) {
            vm.revertToState(snap);
            m.setAnswerShape(shape);
            assertEq(uint8(_opening(lender)), uint8(LibVaipakam.SanctionsRead.Unavailable), "opening read");
            assertEq(uint8(_status(lender)), uint8(LibVaipakam.SanctionsRead.Unavailable), "own list read");
            assertFalse(ProfileFacet(address(diamond)).isSanctionedAddress(lender), "refuses nobody unconfirmed");

            vm.prank(lender);
            vm.expectRevert(IVaipakamErrors.SanctionsOracleUnavailable.selector);
            LibTestOfferPost.poster().createOffer(address(diamond), _buildLenderOfferParams(), type(uint64).max);
            vm.expectRevert(IVaipakamErrors.SanctionsOracleUnavailable.selector);
            ProfileFacet(address(diamond)).refreshSanctionsFlag(lender);

            _repay(loanId);
            vm.prank(lender);
            ClaimFacet(address(diamond)).claimAsLender(loanId);
        }
    }

    /// @dev A list that cannot answer both questions with a boolean is refused
    ///      at the setter.
    function test_setSanctionsOracle_RefusesEveryMalformedAnswer() public {
        for (uint8 shape = 1; shape <= 5; ++shape) {
            MockSanctionsList m = new MockSanctionsList();
            m.setAnswerShape(shape);
            vm.expectRevert(abi.encodeWithSelector(IVaipakamErrors.SanctionsOracleInvalid.selector, address(m)));
            ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        }
    }

    /// @dev While the list cannot be read, a wallet confirmed flagged earlier
    ///      stays refused at its own collection, and nobody else is.
    function test_outage_ConfirmedFlagStillRefusesACollection() public {
        MockSanctionsList m = _installSanctions();
        uint256 loanId = createAndAcceptOffer();
        _repay(loanId);
        m.setFlagged(lender, true);
        ProfileFacet(address(diamond)).refreshSanctionsFlag(lender);
        m.setRevertOnRead(true);
        assertTrue(ProfileFacet(address(diamond)).isSanctionedAddress(lender));
        assertFalse(ProfileFacet(address(diamond)).isSanctionedAddress(borrower));
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, lender));
        ClaimFacet(address(diamond)).claimAsLender(loanId);
        vm.prank(borrower);
        ClaimFacet(address(diamond)).claimAsBorrower(loanId);
    }

    /// @dev With no list set the opening read passes everyone (0), and the raw
    ///      own-list read says it has no answer.
    function test_unsetScreen_OpeningReadPasses() public view {
        assertEq(uint8(_opening(lender)), uint8(LibVaipakam.SanctionsRead.Clean));
        assertEq(uint8(_status(lender)), uint8(LibVaipakam.SanctionsRead.Unavailable));
    }
}
