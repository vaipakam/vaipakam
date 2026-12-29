// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {LibTestProtection} from "./helpers/LibTestProtection.sol";
import {ReadyBalanceFacet} from "../src/facets/ReadyBalanceFacet.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {ArtifactDeploy} from "../script/lib/ArtifactDeploy.sol";

import {VPFIToken} from "../src/token/VPFIToken.sol";
import {VPFIDiscountFacet} from "../src/facets/VPFIDiscountFacet.sol";
import {VPFIDiscountAccumulatorFacet} from "../src/facets/VPFIDiscountAccumulatorFacet.sol";
import {VPFITokenFacet} from "../src/facets/VPFITokenFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {InteractionRewardsFacet} from "../src/facets/InteractionRewardsFacet.sol";
import {ConfigFacet} from "../src/facets/ConfigFacet.sol";
import {NumeraireConfigFacet} from "../src/facets/NumeraireConfigFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {AccessControlFacet} from "../src/facets/AccessControlFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {LibAccessControl} from "../src/libraries/LibAccessControl.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {LibVpfiRecycle} from "../src/libraries/LibVpfiRecycle.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {TestMutatorFacet} from "./mocks/TestMutatorFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {PositionNFT} from "../src/PositionNFT.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {LibTestProtection} from "./helpers/LibTestProtection.sol";
import {LibNotificationFee} from "../src/libraries/LibNotificationFee.sol";
import {NotificationFeeFacet} from "../src/facets/NotificationFeeFacet.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {LibTestVaultBeacon} from "./helpers/LibTestVaultBeacon.sol";
import {LibTestFees} from "./helpers/LibTestFees.sol";
import {FeeLevelsFacet} from "../src/facets/FeeLevelsFacet.sol";
import {LibFeeLevels} from "../src/libraries/LibFeeLevels.sol";

/**
 * @title NotificationFeeTest
 * @notice T-032 + Recycling M1 (#1346) — coverage for
 *         `NotificationFeeFacet.markNotifBilled` + the `LibNotificationFee` library
 *         + the `FeeLevelsFacet.setNotificationFee` setter.
 *
 * M1 re-shapes the tariff (see `LibNotificationFee` /
 * `VpfiRecyclingBalanceGovernorDesign.md` §4.1):
 *   - **Flat native-VPFI tariff** — the configured fee IS the VPFI amount
 *     billed, a quantity, NOT a numeraire figure converted through the
 *     ETH/numeraire oracle + `VPFI_PER_ETH_FIXED_PHASE1` peg (the §14.2
 *     conversion class is forbidden at launch). No oracle in the path.
 *   - **Custody re-route into the recycle loop** — the tariff moves
 *     user-vault → Diamond custody and credits the recycle bucket
 *     (`RecycleSource.NotificationFee`), never routed to treasury.
 *   - **#973/L26 restamp** — the vault debit runs the mandatory discount
 *     accumulator rollup at the post-mutation balance.
 */
contract NotificationFeeTest is SetupTest {
    // #229: VPFIDiscountFacet now cut by `SetupTest.setupHelper()`.
    VPFIToken internal vpfiToken;
    address internal treasuryRecipient;
    address internal billerBot;

    // Recycling M1: the default flat tariff is 0.5 VPFI — the exact amount
    // billed with no config override (no oracle, no numeraire conversion).
    uint256 internal constant EXPECTED_VPFI_AMOUNT = 5e17; // 0.5 VPFI

    // #2721 — the cap both parties consent to in setUp. It covers the
    // default tariff and the 3 VPFI the configured-fee test sets.
    uint256 internal constant CONSENT_CAP = 4e18; // 4 VPFI

    /// @dev Position tokens the scaffold has minted.
    mapping(uint256 => bool) internal _minted;

    function setUp() public {
        setupHelper();

        // Treasury — a real address so we can assert it is NOT credited
        // (M1 routes the tariff into the recycle bucket, not treasury).
        treasuryRecipient = makeAddr("treasury");
        LibTestVaultBeacon.setTreasury(address(diamond), treasuryRecipient);

        // Off-chain biller bot — granted NOTIF_BILLER_ROLE explicitly.
        billerBot = makeAddr("bot.notif");
        AccessControlFacet(address(diamond)).grantRole(
            LibAccessControl.NOTIF_BILLER_ROLE,
            billerBot
        );

        // Deploy VPFI token behind UUPS proxy + register on Diamond.
        VPFIToken impl = new VPFIToken();
        bytes memory initData = abi.encodeCall(
            VPFIToken.initialize,
            (address(this), address(this), address(this))
        );
        ERC1967Proxy proxy = ERC1967Proxy(payable(ArtifactDeploy.deploy(type(ERC1967Proxy).name, abi.encode(address(impl), initData))));
        vpfiToken = VPFIToken(address(proxy));
        VPFITokenFacet(address(diamond)).setVPFIToken(address(vpfiToken));

        // Fund lender + borrower with VPFI, then deposit into their vaults
        // so `markNotifBilled` has something to pull.
        vpfiToken.transfer(lender, 100e18);
        vpfiToken.transfer(borrower, 100e18);

        vm.startPrank(lender);
        vpfiToken.approve(address(diamond), type(uint256).max);
        VPFIDiscountFacet(address(diamond)).depositVPFIToVault(50e18);
        vm.stopPrank();

        vm.startPrank(borrower);
        vpfiToken.approve(address(diamond), type(uint256).max);
        VPFIDiscountFacet(address(diamond)).depositVPFIToVault(50e18);
        vm.stopPrank();

        // #2721 — both parties agree to be billed, up to CONSENT_CAP per
        // loan side. The consent tests below revoke or exceed it.
        vm.prank(lender);
        NotificationFeeFacet(address(diamond)).setNotificationFeeConsent(CONSENT_CAP);
        vm.prank(borrower);
        NotificationFeeFacet(address(diamond)).setNotificationFeeConsent(CONSENT_CAP);
    }

    /// @dev Scaffolds a minimal Active Loan record. `markNotifBilled` reads
    ///      only existence, status and the parties, so the full offer→loan
    ///      flow is unnecessary for these tests.
    function _scaffoldLoan(uint256 loanId) internal {
        _scaffoldLoanWithStatus(loanId, LibVaipakam.LoanStatus.Active);
    }

    function _scaffoldLoanWithStatus(uint256 loanId, LibVaipakam.LoanStatus status) internal {
        LibVaipakam.Loan memory loan;
        loan.lender = lender;
        loan.borrower = borrower;
        loan.principal = 100e18;
        loan.principalAsset = mockERC20;
        loan.interestRateBps = 500;
        loan.durationDays = 30;
        loan.status = status;
        loan.lenderTokenId = _positionToken(loanId, true);
        loan.borrowerTokenId = _positionToken(loanId, false);
        TestMutatorFacet(address(diamond)).setLoan(loanId, loan);
        if (loanId > 0) {
            TestMutatorFacet(address(diamond)).setNextLoanId(loanId);
        }
    }

    /// @dev The position token of one side of `loanId`, minted once: the side
    ///      billed is the token's present holder.
    function _positionToken(uint256 loanId, bool lenderSide) internal returns (uint256 tokenId) {
        tokenId = 1_000 + 2 * loanId + (lenderSide ? 0 : 1);
        if (_minted[tokenId]) return tokenId;
        _minted[tokenId] = true;
        vm.prank(address(diamond));
        VaipakamNFTFacet(address(diamond)).mintNFT(
            lenderSide ? lender : borrower,
            tokenId,
            0,
            loanId,
            lenderSide,
            LibVaipakam.LoanPositionStatus.LoanInitiated
        );
    }

    /// @dev Pass a side's position token to `to`, who opens a vault holding
    ///      `stake` VPFI first.
    function _passPosition(address from, address to, uint256 tokenId, uint256 stake) internal {
        vpfiToken.transfer(to, stake);
        vm.startPrank(to);
        vpfiToken.approve(address(diamond), type(uint256).max);
        VPFIDiscountFacet(address(diamond)).depositVPFIToVault(stake);
        vm.stopPrank();
        PositionNFT core = LibTestPositionNFT.core(address(diamond));
        // The last change moved the token's state: it waits past that block and
        // the stated time before it moves.
        vm.roll(vm.getBlockNumber() + 1);
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        vm.prank(from);
        core.transferFrom(from, to, tokenId);
    }

    // ─── Happy-path bills — custody re-route + recycle credit ────────────

    function test_markNotifBilled_LenderSide_DebitsVaultToRecycleBucket()
        public
    {
        _scaffoldLoan(1);
        address lenderVault = VaultFactoryFacet(address(diamond))
            .getOrCreateUserVault(lender);

        uint256 vaultBefore = vpfiToken.balanceOf(lenderVault);
        uint256 treasuryBefore = vpfiToken.balanceOf(treasuryRecipient);
        uint256 diamondBefore = vpfiToken.balanceOf(address(diamond));
        uint256 bucketBefore =
            ConfigFacet(address(diamond)).getRecycleBucket();

        vm.prank(billerBot);
        NotificationFeeFacet(address(diamond)).markNotifBilled(1, true);

        // Vault lost the flat tariff.
        assertEq(
            vaultBefore - vpfiToken.balanceOf(lenderVault),
            EXPECTED_VPFI_AMOUNT,
            "lender vault debited"
        );
        // Diamond GAINED the tariff — it now sits in Diamond custody.
        assertEq(
            vpfiToken.balanceOf(address(diamond)) - diamondBefore,
            EXPECTED_VPFI_AMOUNT,
            "Diamond took custody"
        );
        // Recycle bucket grew by the tariff (the absorption credit).
        assertEq(
            ConfigFacet(address(diamond)).getRecycleBucket() - bucketBefore,
            EXPECTED_VPFI_AMOUNT,
            "recycle bucket credited"
        );
        // Treasury UNCHANGED — the tariff is recycled, not a treasury cut.
        assertEq(
            vpfiToken.balanceOf(treasuryRecipient),
            treasuryBefore,
            "treasury not credited"
        );
        // Flag set.
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond))
            .getLoanDetails(1);
        assertTrue(loan.lenderNotifBilled, "lender flag set");
        assertFalse(loan.borrowerNotifBilled, "borrower flag NOT set");
    }

    function test_markNotifBilled_BorrowerSide_DebitsVaultToRecycleBucket()
        public
    {
        _scaffoldLoan(1);
        address borrowerVault = VaultFactoryFacet(address(diamond))
            .getOrCreateUserVault(borrower);

        uint256 vaultBefore = vpfiToken.balanceOf(borrowerVault);
        uint256 bucketBefore =
            ConfigFacet(address(diamond)).getRecycleBucket();

        vm.prank(billerBot);
        NotificationFeeFacet(address(diamond)).markNotifBilled(1, false);

        assertEq(
            vaultBefore - vpfiToken.balanceOf(borrowerVault),
            EXPECTED_VPFI_AMOUNT,
            "borrower vault debited"
        );
        assertEq(
            ConfigFacet(address(diamond)).getRecycleBucket() - bucketBefore,
            EXPECTED_VPFI_AMOUNT,
            "recycle bucket credited"
        );
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond))
            .getLoanDetails(1);
        assertFalse(loan.lenderNotifBilled, "lender flag NOT set");
        assertTrue(loan.borrowerNotifBilled, "borrower flag set");
    }

    /// @notice The credit surfaces on the `VpfiRecycled` feed under the
    ///         `NotificationFee` source, keyed by loanId — the first live
    ///         non-forfeit absorption class.
    function test_markNotifBilled_EmitsVpfiRecycledWithNotificationFeeSource()
        public
    {
        _scaffoldLoan(1);

        // The schedule must be RUNNING for the day-attributed event, and
        // this fixture does not start it by default — so say so explicitly
        // rather than relying on whatever state setUp happens to leave
        // (#1504). Before that change both branches emitted the same event
        // and the distinction did not exist; now it does, and an implicit
        // fixture would silently test the other one.
        InteractionRewardsFacet(address(diamond))
            .setInteractionLaunchTimestamp(block.timestamp);

        // Match indexed source + indexed refId (loanId); leave the data
        // (amount, dayId) unchecked — the bucket-delta assertions above
        // pin the amount.
        vm.expectEmit(true, true, false, false, address(diamond));
        emit LibVpfiRecycle.VpfiRecycled(
            uint8(LibVpfiRecycle.RecycleSource.NotificationFee),
            1,
            EXPECTED_VPFI_AMOUNT,
            0
        );

        vm.prank(billerBot);
        NotificationFeeFacet(address(diamond)).markNotifBilled(1, true);
    }

    /**
     * The same bill BEFORE the schedule starts announces itself as
     * pre-launch (#1504).
     *
     * Not a hypothetical branch: the notification fee is the first live
     * non-forfeit absorption class and is ungated by arming, so a
     * deployment can bill fees for an arbitrary period before day 0 exists.
     * That is precisely the value that used to be filed under day 0.
     */
    function test_markNotifBilled_PreLaunch_EmitsPreLaunchEvent() public {
        _scaffoldLoan(1);

        vm.expectEmit(true, true, false, false, address(diamond));
        emit LibVpfiRecycle.VpfiRecycledPreLaunch(
            uint8(LibVpfiRecycle.RecycleSource.NotificationFee),
            1,
            EXPECTED_VPFI_AMOUNT
        );

        vm.prank(billerBot);
        NotificationFeeFacet(address(diamond)).markNotifBilled(1, true);
    }

    // ─── #973 / L26 — discount restamp on the vault debit ────────────────

    /// @notice The bill refreshes the payer's tier record (since #1820 the
    ///         vault withdrawal does it at the write) — closing the L26 gap
    ///         where a VPFI outflow left a stale fee-tier stamp behind.
    function test_markNotifBilled_RestampsPayerDiscountTier() public {
        _scaffoldLoan(1);

        // Assert the tier record refresh is invoked during the bill (the
        // self-call routes through the Diamond by selector). A prefix
        // match on the selector proves it runs, without coupling to the
        // TWA internals.
        vm.expectCall(
            address(diamond),
            abi.encodeWithSelector(
                VPFIDiscountAccumulatorFacet.syncTierRecord.selector
            )
        );

        vm.prank(billerBot);
        NotificationFeeFacet(address(diamond)).markNotifBilled(1, true);
    }

    // ─── Idempotent ──────────────────────────────────────────────────────

    function test_markNotifBilled_IsIdempotentOnSecondCall() public {
        _scaffoldLoan(1);
        address lenderVault = VaultFactoryFacet(address(diamond))
            .getOrCreateUserVault(lender);

        vm.prank(billerBot);
        NotificationFeeFacet(address(diamond)).markNotifBilled(1, true);
        uint256 vaultAfterFirst = vpfiToken.balanceOf(lenderVault);

        vm.prank(billerBot);
        NotificationFeeFacet(address(diamond)).markNotifBilled(1, true);

        assertEq(
            vpfiToken.balanceOf(lenderVault),
            vaultAfterFirst,
            "second call did not double-debit"
        );
    }

    // ─── Role gating ─────────────────────────────────────────────────────

    function test_markNotifBilled_RevertsWhenCallerLacksRole() public {
        _scaffoldLoan(1);
        address attacker = makeAddr("attacker");
        vm.prank(attacker);
        vm.expectRevert(); // AccessControlUnauthorizedAccount(attacker, NOTIF_BILLER_ROLE)
        NotificationFeeFacet(address(diamond)).markNotifBilled(1, true);
    }

    // ─── Loan-existence guard ────────────────────────────────────────────

    function test_markNotifBilled_RevertsOnLoanIdZero() public {
        _scaffoldLoan(1);
        vm.prank(billerBot);
        vm.expectRevert(IVaipakamErrors.InvalidLoanStatus.selector);
        NotificationFeeFacet(address(diamond)).markNotifBilled(0, true);
    }

    function test_markNotifBilled_RevertsOnLoanIdAboveNext() public {
        _scaffoldLoan(1);
        vm.prank(billerBot);
        vm.expectRevert(IVaipakamErrors.InvalidLoanStatus.selector);
        NotificationFeeFacet(address(diamond)).markNotifBilled(2, true);
    }

    // ─── Insufficient VPFI ───────────────────────────────────────────────

    function test_markNotifBilled_RevertsWhenPayerVaultEmpty() public {
        _scaffoldLoan(1);

        // Empty the lender's VPFI vault.
        address lenderVault = VaultFactoryFacet(address(diamond))
            .getOrCreateUserVault(lender);
        uint256 lenderVaultBalance = vpfiToken.balanceOf(lenderVault);
        vm.prank(lender);
        VPFIDiscountFacet(address(diamond)).withdrawVPFIFromVault(
            lenderVaultBalance, lender,
            lenderVaultBalance
        );

        vm.prank(billerBot);
        vm.expectRevert(); // ProxyCallFailed("Withdraw ERC20 failed") OR similar
        NotificationFeeFacet(address(diamond)).markNotifBilled(1, true);
    }

    // ─── Flat tariff — no oracle, exact configured amount ────────────────

    /// @notice The bill charges EXACTLY the configured flat VPFI tariff,
    ///         with no oracle/ETH-price dependence.
    function test_markNotifBilled_ChargesExactConfiguredFlatTariff() public {
        _scaffoldLoan(1);
        // Governance sets a distinct flat tariff (VPFI wei).
        LibTestFees.setNotificationFee(address(diamond), 3e18); // 3 VPFI

        address lenderVault = VaultFactoryFacet(address(diamond))
            .getOrCreateUserVault(lender);
        uint256 vaultBefore = vpfiToken.balanceOf(lenderVault);

        vm.prank(billerBot);
        NotificationFeeFacet(address(diamond)).markNotifBilled(1, true);

        assertEq(
            vaultBefore - vpfiToken.balanceOf(lenderVault),
            3e18,
            "charges the exact flat tariff"
        );
    }

    // ─── Both sides independent ──────────────────────────────────────────

    function test_markNotifBilled_BothSidesIndependent() public {
        _scaffoldLoan(1);

        vm.prank(billerBot);
        NotificationFeeFacet(address(diamond)).markNotifBilled(1, true);
        vm.prank(billerBot);
        NotificationFeeFacet(address(diamond)).markNotifBilled(1, false);

        LibVaipakam.Loan memory loan = LoanFacet(address(diamond))
            .getLoanDetails(1);
        assertTrue(loan.lenderNotifBilled, "lender billed");
        assertTrue(loan.borrowerNotifBilled, "borrower billed");
    }

    // ─── Governance bounds on setNotificationFee ──────────────────────

    function test_setNotificationFee_AcceptsValidValue() public {
        LibTestFees.setNotificationFee(address(diamond), 5e18); // 5 VPFI
        (uint256 feeVpfi, ) = ConfigFacet(address(diamond))
            .getNotificationFeeConfig();
        assertEq(feeVpfi, 5e18, "tariff updated");
    }

    function test_setNotificationFee_ZeroResetsToDefault() public {
        LibTestFees.setNotificationFee(address(diamond), 5e18);
        LibTestFees.setNotificationFee(address(diamond), 0);
        (uint256 feeVpfi, ) = ConfigFacet(address(diamond))
            .getNotificationFeeConfig();
        assertEq(
            feeVpfi,
            LibVaipakam.NOTIFICATION_FEE_DEFAULT,
            "tariff reset to default (0.5 VPFI)"
        );
    }

    function test_setNotificationFee_RevertsBelowFloor() public {
        // Floor = 1e17 (0.1 VPFI); 5e16 (0.05 VPFI) is below floor.
        vm.expectRevert(
            abi.encodeWithSelector(
                FeeLevelsFacet.FeeOutOfRange.selector,
                LibFeeLevels.Fee.NotificationFee,
                0,
                uint256(5e16),
                LibVaipakam.MIN_NOTIFICATION_FEE_FLOOR,
                LibVaipakam.MAX_NOTIFICATION_FEE_CEIL
            )
        );
        LibTestFees.setNotificationFee(address(diamond), 5e16);
    }

    function test_setNotificationFee_RevertsAboveCeiling() public {
        // Ceiling = 5e18 (5 VPFI); 6e18 is above ceiling.
        vm.expectRevert(
            abi.encodeWithSelector(
                FeeLevelsFacet.FeeOutOfRange.selector,
                LibFeeLevels.Fee.NotificationFee,
                0,
                uint256(6e18),
                LibVaipakam.MIN_NOTIFICATION_FEE_FLOOR,
                LibVaipakam.MAX_NOTIFICATION_FEE_CEIL
            )
        );
        LibTestFees.setNotificationFee(address(diamond), 6e18);
    }

    // ─── Accrual counter ─────────────────────────────────────────────────

    function test_markNotifBilled_IncrementsAccruedCounter() public {
        _scaffoldLoan(1);

        (, uint256 accruedBefore) =
            ConfigFacet(address(diamond)).getNotificationFeeConfig();

        vm.prank(billerBot);
        NotificationFeeFacet(address(diamond)).markNotifBilled(1, true);
        vm.prank(billerBot);
        NotificationFeeFacet(address(diamond)).markNotifBilled(1, false);

        (, uint256 accruedAfter) =
            ConfigFacet(address(diamond)).getNotificationFeeConfig();
        // Two bills × the flat tariff each.
        assertEq(
            accruedAfter - accruedBefore,
            2 * EXPECTED_VPFI_AMOUNT,
            "accrued counter saw both bills"
        );
    }

    // ─── #2721 — on-chain billing consent ────────────────────────────────

    /// @dev The billing role cannot charge a wallet that never agreed to
    ///      pay: a leaked biller key against a non-consenting payer moves
    ///      nothing and leaves the side unbilled.
    function test_markNotifBilled_RefusesPayerWithoutConsent() public {
        _scaffoldLoan(1);
        vm.prank(borrower);
        NotificationFeeFacet(address(diamond)).setNotificationFeeConsent(0);
        address borrowerVault = VaultFactoryFacet(address(diamond))
            .getOrCreateUserVault(borrower);
        uint256 vaultBefore = vpfiToken.balanceOf(borrowerVault);

        vm.prank(billerBot);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibNotificationFee.NotificationFeeNotConsented.selector,
                borrower,
                EXPECTED_VPFI_AMOUNT,
                uint256(0)
            )
        );
        NotificationFeeFacet(address(diamond)).markNotifBilled(1, false);

        assertEq(vpfiToken.balanceOf(borrowerVault), vaultBefore, "nothing debited");
        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(1);
        assertFalse(loan.borrowerNotifBilled, "side stays unbilled");
    }

    /// @dev A fee raised above the payer's cap is refused: consent to a
    ///      lower fee is not consent to a later, higher one.
    function test_markNotifBilled_RefusesFeeAboveConsentedCap() public {
        _scaffoldLoan(1);
        LibTestFees.setNotificationFee(address(diamond), 5e18);

        vm.prank(billerBot);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibNotificationFee.NotificationFeeNotConsented.selector,
                lender,
                uint256(5e18),
                CONSENT_CAP
            )
        );
        NotificationFeeFacet(address(diamond)).markNotifBilled(1, true);
    }

    /// @dev A fee exactly at the cap is within the consent.
    function test_markNotifBilled_BillsAtExactlyTheConsentedCap() public {
        _scaffoldLoan(1);
        LibTestFees.setNotificationFee(address(diamond), CONSENT_CAP);
        address lenderVault = VaultFactoryFacet(address(diamond))
            .getOrCreateUserVault(lender);
        uint256 vaultBefore = vpfiToken.balanceOf(lenderVault);

        vm.prank(billerBot);
        NotificationFeeFacet(address(diamond)).markNotifBilled(1, true);

        assertEq(vaultBefore - vpfiToken.balanceOf(lenderVault), CONSENT_CAP, "billed the cap");
    }

    /// @dev The side billed is the position token's present holder: who holds
    ///      it now consents and pays, and who sold it does neither.
    function test_markNotifBilled_BillsThePresentHolder_eachSide() public {
        for (uint256 i; i < 2; ++i) {
            bool lenderSide = i == 0;
            address seller = lenderSide ? lender : borrower;
            address holder = makeAddr(lenderSide ? "newLender" : "newBorrower");
            _scaffoldLoan(1);
            _passPosition(seller, holder, _positionToken(1, lenderSide), 10e18);

            // The seller's own consent, still on record, covers nobody else.
            vm.prank(billerBot);
            vm.expectRevert(
                abi.encodeWithSelector(
                    LibNotificationFee.NotificationFeeNotConsented.selector, holder, EXPECTED_VPFI_AMOUNT, uint256(0)
                )
            );
            NotificationFeeFacet(address(diamond)).markNotifBilled(1, lenderSide);

            vm.prank(holder);
            NotificationFeeFacet(address(diamond)).setNotificationFeeConsent(CONSENT_CAP);
            address sellerVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(seller);
            address holderVault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(holder);
            uint256 sellerBefore = vpfiToken.balanceOf(sellerVault);
            vm.prank(billerBot);
            NotificationFeeFacet(address(diamond)).markNotifBilled(1, lenderSide);
            assertEq(vpfiToken.balanceOf(sellerVault), sellerBefore, "who sold the position pays nothing");
            assertEq(vpfiToken.balanceOf(holderVault), 10e18 - EXPECTED_VPFI_AMOUNT, "the present holder pays");
        }
    }

    /// @dev A locked account's cap may go down, never up.
    function test_setNotificationFeeConsent_lockedAccountOnlyLowers() public {
        LibTestProtection.hold(address(diamond), lender, true);
        vm.prank(lender);
        vm.expectRevert(abi.encodeWithSelector(LibProtectedAccount.ProtectedVaultLocked.selector, lender));
        NotificationFeeFacet(address(diamond)).setNotificationFeeConsent(CONSENT_CAP + 1);

        vm.startPrank(lender);
        NotificationFeeFacet(address(diamond)).setNotificationFeeConsent(CONSENT_CAP);
        NotificationFeeFacet(address(diamond)).setNotificationFeeConsent(1e18);
        NotificationFeeFacet(address(diamond)).setNotificationFeeConsent(0);
        vm.stopPrank();
        (uint256 cap,) = NotificationFeeFacet(address(diamond)).getNotificationFeeConsent(lender);
        assertEq(cap, 0, "revoked while locked");
    }

    /// @dev A closed loan's parties cannot be billed, consent or not.
    function test_markNotifBilled_RefusesALoanThatIsNotActive() public {
        LibVaipakam.LoanStatus[4] memory closed = [
            LibVaipakam.LoanStatus.Repaid,
            LibVaipakam.LoanStatus.Defaulted,
            LibVaipakam.LoanStatus.Settled,
            LibVaipakam.LoanStatus.FallbackPending
        ];
        for (uint256 i; i < closed.length; ++i) {
            _scaffoldLoanWithStatus(1, closed[i]);
            vm.prank(billerBot);
            vm.expectRevert(
                abi.encodeWithSelector(
                    LibNotificationFee.NotificationBillingLoanNotActive.selector,
                    uint256(1)
                )
            );
            NotificationFeeFacet(address(diamond)).markNotifBilled(1, true);
        }
    }

    /// @dev A retry on a side billed while the loan was open stays a
    ///      silent no-op after the loan closes, and after consent is
    ///      revoked: the refusals guard new debits only.
    function test_markNotifBilled_BilledSideStaysANoOpAfterCloseAndRevoke() public {
        _scaffoldLoan(1);
        vm.prank(billerBot);
        NotificationFeeFacet(address(diamond)).markNotifBilled(1, true);

        LibVaipakam.Loan memory loan = LoanFacet(address(diamond)).getLoanDetails(1);
        loan.status = LibVaipakam.LoanStatus.Repaid;
        TestMutatorFacet(address(diamond)).setLoan(1, loan);
        vm.prank(lender);
        NotificationFeeFacet(address(diamond)).setNotificationFeeConsent(0);

        vm.prank(billerBot);
        NotificationFeeFacet(address(diamond)).markNotifBilled(1, true);
    }

    // ─── #2769 — the payer must read clean on the sanctions oracle ───────

    /// @dev Installs a scriptable sanctions oracle. Callers read any vault
    ///      address they need BEFORE flagging, because resolving a flagged
    ///      wallet's vault is itself screened.
    function _installSanctionsOracle() internal returns (MockSanctionsList oracle) {
        oracle = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(oracle));
    }

    /// @dev A flagged payer is refused before anything moves, by name, and
    ///      the side stays billable once the wallet is de-listed.
    function test_markNotifBilled_RefusesFlaggedPayer_BillsOnceDelisted() public {
        _scaffoldLoan(1);
        address borrowerVault = VaultFactoryFacet(address(diamond))
            .getOrCreateUserVault(borrower);
        uint256 vaultBefore = vpfiToken.balanceOf(borrowerVault);
        uint256 bucketBefore = ConfigFacet(address(diamond)).getRecycleBucket();
        MockSanctionsList oracle = _installSanctionsOracle();
        oracle.setFlagged(borrower, true);

        vm.prank(billerBot);
        vm.expectRevert(
            abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, borrower)
        );
        NotificationFeeFacet(address(diamond)).markNotifBilled(1, false);

        assertEq(vpfiToken.balanceOf(borrowerVault), vaultBefore, "nothing debited");
        assertEq(ConfigFacet(address(diamond)).getRecycleBucket(), bucketBefore, "no bucket credit");
        assertFalse(
            LoanFacet(address(diamond)).getLoanDetails(1).borrowerNotifBilled,
            "side stays unbilled"
        );

        oracle.setFlagged(borrower, false);
        vm.prank(billerBot);
        NotificationFeeFacet(address(diamond)).markNotifBilled(1, false);
        assertEq(
            vpfiToken.balanceOf(borrowerVault),
            vaultBefore - EXPECTED_VPFI_AMOUNT,
            "billed once de-listed"
        );
    }

    /// @dev The screen is on the payer, not on the loan: a flagged borrower
    ///      does not stop the clean lender's side being billed.
    function test_markNotifBilled_FlaggedCounterpartyDoesNotBlockTheCleanSide() public {
        _scaffoldLoan(1);
        address lenderVault = VaultFactoryFacet(address(diamond))
            .getOrCreateUserVault(lender);
        uint256 vaultBefore = vpfiToken.balanceOf(lenderVault);
        MockSanctionsList oracle = _installSanctionsOracle();
        oracle.setFlagged(borrower, true);

        vm.prank(billerBot);
        NotificationFeeFacet(address(diamond)).markNotifBilled(1, true);
        assertEq(vpfiToken.balanceOf(lenderVault), vaultBefore - EXPECTED_VPFI_AMOUNT, "lender billed");
    }

    /// @dev While the oracle cannot be read the bill fails CLOSED, and the
    ///      side is billed on a retry once the oracle answers again.
    function test_markNotifBilled_RefusesDuringOracleOutage_BillsOnRetry() public {
        _scaffoldLoan(1);
        address lenderVault = VaultFactoryFacet(address(diamond))
            .getOrCreateUserVault(lender);
        uint256 vaultBefore = vpfiToken.balanceOf(lenderVault);
        MockSanctionsList oracle = _installSanctionsOracle();
        oracle.setRevertOnRead(true);

        vm.prank(billerBot);
        vm.expectRevert(IVaipakamErrors.SanctionsOracleUnavailable.selector);
        NotificationFeeFacet(address(diamond)).markNotifBilled(1, true);
        assertEq(vpfiToken.balanceOf(lenderVault), vaultBefore, "nothing debited during the outage");
        assertFalse(
            LoanFacet(address(diamond)).getLoanDetails(1).lenderNotifBilled,
            "side stays unbilled"
        );

        oracle.setRevertOnRead(false);
        vm.prank(billerBot);
        NotificationFeeFacet(address(diamond)).markNotifBilled(1, true);
        assertEq(vpfiToken.balanceOf(lenderVault), vaultBefore - EXPECTED_VPFI_AMOUNT, "billed on retry");
    }

    /// @dev An already-billed side stays a silent no-op even once its payer
    ///      is flagged, so a retry of a completed bill never reverts.
    function test_markNotifBilled_BilledSideStaysANoOpAfterTheFlag() public {
        _scaffoldLoan(1);
        vm.prank(billerBot);
        NotificationFeeFacet(address(diamond)).markNotifBilled(1, true);

        MockSanctionsList oracle = _installSanctionsOracle();
        oracle.setFlagged(lender, true);
        vm.prank(billerBot);
        NotificationFeeFacet(address(diamond)).markNotifBilled(1, true);
    }

    function test_setNotificationFeeConsent_RecordsTheCallersOwnCapAndEmits() public {
        address alice = makeAddr("alice");
        vm.expectEmit(true, false, false, true, address(diamond));
        emit LibNotificationFee.NotificationFeeConsentSet(alice, 0, 2e18);
        vm.prank(alice);
        NotificationFeeFacet(address(diamond)).setNotificationFeeConsent(2e18);

        (uint256 cap, bool covers) = NotificationFeeFacet(address(diamond)).getNotificationFeeConsent(alice);
        assertEq(cap, 2e18, "alice's cap");
        assertTrue(covers, "2 VPFI covers the 0.5 VPFI default");

        // Nobody else's record moved.
        (uint256 otherCap, ) = NotificationFeeFacet(address(diamond)).getNotificationFeeConsent(makeAddr("bob"));
        assertEq(otherCap, 0, "bob untouched");

        // A revoke reports the previous cap.
        vm.expectEmit(true, false, false, true, address(diamond));
        emit LibNotificationFee.NotificationFeeConsentSet(alice, 2e18, 0);
        vm.prank(alice);
        NotificationFeeFacet(address(diamond)).setNotificationFeeConsent(0);
        (cap, covers) = NotificationFeeFacet(address(diamond)).getNotificationFeeConsent(alice);
        assertEq(cap, 0, "revoked");
        assertFalse(covers, "no consent covers nothing");
    }

    function test_getNotificationFeeConsent_ReportsACapBelowTheCurrentFee() public {
        LibTestFees.setNotificationFee(address(diamond), 5e18);
        (uint256 cap, bool covers) = NotificationFeeFacet(address(diamond)).getNotificationFeeConsent(lender);
        assertEq(cap, CONSENT_CAP, "cap as set");
        assertFalse(covers, "4 VPFI does not cover a 5 VPFI fee");
    }

    function test_setNotificationFeeConsent_RefusesACapAboveTheCeiling() public {
        uint256 ceiling = LibVaipakam.MAX_NOTIFICATION_FEE_CEIL;
        vm.prank(lender);
        vm.expectRevert(
            abi.encodeWithSelector(
                LibNotificationFee.NotificationFeeConsentAboveCeiling.selector,
                ceiling + 1,
                ceiling
            )
        );
        NotificationFeeFacet(address(diamond)).setNotificationFeeConsent(ceiling + 1);

        // The ceiling itself is accepted: consent to any fee governance can set.
        vm.prank(lender);
        NotificationFeeFacet(address(diamond)).setNotificationFeeConsent(ceiling);
    }

    /// @dev Withdrawing consent stays possible while the protocol is paused.
    function test_setNotificationFeeConsent_RevokeWorksWhilePaused() public {
        AdminFacet(address(diamond)).pause();
        vm.prank(lender);
        NotificationFeeFacet(address(diamond)).setNotificationFeeConsent(0);
        (uint256 cap, ) = NotificationFeeFacet(address(diamond)).getNotificationFeeConsent(lender);
        assertEq(cap, 0, "revoked while paused");
    }

    // ─── What the vault says is the owner's follows the payment ───

    function test_markNotifBilled_LowersWhatTheVaultShowsAsTheOwners() public {
        _scaffoldLoan(1);
        vm.prank(billerBot);
        NotificationFeeFacet(address(diamond)).markNotifBilled(1, true);
        assertEq(
            VaultDepositoryFacet(address(diamond)).getDepositoryHolding(lender, address(vpfiToken), 0),
            50e18 - EXPECTED_VPFI_AMOUNT,
            "what is left is what is shown"
        );
    }

    /// @dev A fee, not a purchase: a protected account's fee is paid without
    ///      any Ready balance, and Ready stays as it is.
    function test_markNotifBilled_ProtectedPayer_PaysWithoutReady() public {
        _scaffoldLoan(1);
        LibTestProtection.enable(address(diamond), lender, 2 days);
        vm.prank(billerBot);
        NotificationFeeFacet(address(diamond)).markNotifBilled(1, true);
        assertEq(
            VaultDepositoryFacet(address(diamond)).getDepositoryHolding(lender, address(vpfiToken), 0),
            50e18 - EXPECTED_VPFI_AMOUNT
        );
        assertEq(ReadyBalanceFacet(address(diamond)).readySpendable(lender, address(vpfiToken)), 0);
    }
}
