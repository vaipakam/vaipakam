// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Script} from "forge-std/Script.sol";
import {console} from "forge-std/console.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {Deployments} from "./lib/Deployments.sol";
import {OfferPostCommit} from "./lib/OfferPostCommit.sol";

/**
 * @title SeedAnvilOffers
 * @notice Anvil-only: creates one matchable lender + borrower offer
 *         pair so the keeper-bot's `offerMatcher` detector has
 *         something to chew on. Designed to land a midpoint match
 *         that satisfies HF >= 1.5 against the mock-priced mUsdc /
 *         mWbtc pair from `DeployTestnetLiquidityMocks`.
 *
 * @dev Hard-gated to `block.chainid == 31337`. Uses anvil's well-known
 *      prefunded keys (Foundry's standard mnemonic) for the lender
 *      and borrower so the script is deterministic across operator
 *      machines:
 *        - lender = anvil account #3 (0x90F7...b906)
 *        - borrower = anvil account #4 (0x15d3...6A65)
 *
 *      The deployer (anvil #0) holds the full mUsdc/mWbtc supply
 *      from the mocks deploy. This script transfers operating
 *      balances to lender + borrower before they create offers.
 *
 *      Required env vars:
 *        - DEPLOYER_PRIVATE_KEY        : anvil account #0 (deployer; holds mocks supply)
 *        - ADMIN_PRIVATE_KEY  : anvil account #1 (admin; grants KYC tiers)
 *
 *      Hardcoded (Foundry's standard test keys):
 *        - LENDER_ANVIL_KEY    = anvil account #3
 *        - BORROWER_ANVIL_KEY  = anvil account #4
 *
 *      Idempotent on the funding side (transfers + approvals are
 *      capped at observable balances). Each run creates a NEW pair
 *      of offers — re-running grows the order book, useful for
 *      multi-bucket bot smoke tests.
 *
 *      Matching arithmetic for the seeded pair:
 *        Lender:   amountMin=500 mUsdc, amountMax=2000 mUsdc,
 *                  rateMin=400bps, rateMax=600bps,
 *                  collateralAmount=0.2 mWbtc at amountMax (= $12k),
 *                  durationDays=30.
 *        Borrower: amount=1000 mUsdc (single-fill in Phase 1),
 *                  rate=450-550bps,
 *                  collateralAmount=0.15 mWbtc (= $9k),
 *                  durationDays=30.
 *        Midpoint: matchAmount=1000 mUsdc, matchRateBps=500,
 *                  reqCollateral=0.1 mWbtc ($6k @ $60k/BTC mock).
 *        HF at match: collateral-USD / debt-USD ≈ 6.0 — well above 1.5.
 */
contract SeedAnvilOffers is Script {
    /// @dev Foundry standard test mnemonic — anvil's prefunded
    ///      accounts. Public knowledge; never use these on a network
    ///      with real value.
    uint256 internal constant LENDER_ANVIL_KEY =
        0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6;
    uint256 internal constant BORROWER_ANVIL_KEY =
        0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a;

    // mUsdc has 6 decimals, mWbtc has 8 decimals (matches the mocks).
    uint256 internal constant LENDER_AMOUNT_MIN = 500e6;       // 500 mUsdc
    uint256 internal constant LENDER_AMOUNT_MAX = 2000e6;      // 2000 mUsdc
    uint256 internal constant BORROWER_AMOUNT = 1000e6;        // 1000 mUsdc (single-fill)
    uint256 internal constant LENDER_COLLAT = 2e7;             // 0.2 mWbtc
    uint256 internal constant BORROWER_COLLAT = 15e6;          // 0.15 mWbtc
    uint256 internal constant LENDER_RATE_MIN = 400;
    uint256 internal constant LENDER_RATE_MAX = 600;
    uint256 internal constant BORROWER_RATE_MIN = 450;
    uint256 internal constant BORROWER_RATE_MAX = 550;
    uint256 internal constant DURATION_DAYS = 30;

    function run() external {
        require(
            block.chainid == 31337,
            "SeedAnvilOffers: refusing to run outside anvil (chainid != 31337)"
        );

        uint256 deployerKey = vm.envUint("DEPLOYER_PRIVATE_KEY");
        uint256 adminKey = vm.envUint("ADMIN_PRIVATE_KEY");
        address diamond = Deployments.readDiamond();
        address mUsdc = Deployments.readMockERC20A();
        address mWbtc = Deployments.readMockERC20B();

        require(diamond != address(0), "SeedAnvilOffers: diamond not deployed");
        require(mUsdc != address(0), "SeedAnvilOffers: mUSDC not deployed");
        require(mWbtc != address(0), "SeedAnvilOffers: mWBTC not deployed");

        address lender = vm.addr(LENDER_ANVIL_KEY);
        address borrower = vm.addr(BORROWER_ANVIL_KEY);

        console.log("=== Seed Anvil Offers ===");
        console.log("Diamond:  ", diamond);
        console.log("mUSDC:    ", mUsdc);
        console.log("mWBTC:    ", mWbtc);
        console.log("Lender:   ", lender);
        console.log("Borrower: ", borrower);

        // ── Step 1: Deployer transfers operating balances ───────────────
        // The mocks deploy minted everything to the deployer; spread
        // some to the lender (mUsdc for principal) and borrower (mWbtc
        // for collateral). Capped at LENDER_AMOUNT_MAX / BORROWER_COLLAT
        // so re-running the script doesn't drain the deployer's float.
        vm.startBroadcast(deployerKey);
        IERC20(mUsdc).transfer(lender, LENDER_AMOUNT_MAX);
        IERC20(mWbtc).transfer(borrower, BORROWER_COLLAT);
        vm.stopBroadcast();

        // ── Step 2: Admin tags both sides Tier2 KYC ────────────────────
        // KYC enforcement is OFF on retail deploys (per CLAUDE.md), so
        // these calls are no-ops at the gate level. Setting the tier
        // anyway keeps the user dashboard's "your KYC tier" view
        // populated, as the positive-flow fixture
        // (`positive-flows/PositiveFlowsBase.sol`) does.
        vm.startBroadcast(adminKey);
        ProfileFacet(diamond).updateKYCTier(lender, LibVaipakam.KYCTier.Tier2);
        ProfileFacet(diamond).updateKYCTier(borrower, LibVaipakam.KYCTier.Tier2);
        ProfileFacet(diamond).setTradeAllowance("US", "US", true);
        vm.stopBroadcast();

        _setCountryIfUnset(LENDER_ANVIL_KEY, lender, "US");
        _setCountryIfUnset(BORROWER_ANVIL_KEY, borrower, "US");

        // ── Step 3: Lender creates the range offer ──────────────────────
        vm.startBroadcast(LENDER_ANVIL_KEY);
        IERC20(mUsdc).approve(diamond, LENDER_AMOUNT_MAX);
        uint256 lenderOfferId = OfferPostCommit.post(LENDER_ANVIL_KEY, diamond,
            _lenderOfferParams(mUsdc, mWbtc),
            type(uint64).max
        );
        vm.stopBroadcast();

        // ── Step 4: Borrower creates the matching single-fill offer ─────
        vm.startBroadcast(BORROWER_ANVIL_KEY);
        IERC20(mWbtc).approve(diamond, BORROWER_COLLAT);
        uint256 borrowerOfferId = OfferPostCommit.post(BORROWER_ANVIL_KEY, diamond,
            _borrowerOfferParams(mUsdc, mWbtc),
            type(uint64).max
        );
        vm.stopBroadcast();

        console.log("");
        console.log("Lender offer id:   ", lenderOfferId);
        console.log("Borrower offer id: ", borrowerOfferId);
        console.log("");
        console.log("Run the bot - it should fire matchOffers within one tick:");
        console.log("  cd ../vaipakam-keeper-bot && npm start");
    }

    function _setCountryIfUnset(uint256 key, address acct, string memory code) internal {
        address diamond = Deployments.readDiamond();
        bytes32 existing = keccak256(bytes(ProfileFacet(diamond).getUserCountry(acct)));
        if (existing != keccak256("")) return;
        vm.startBroadcast(key);
        ProfileFacet(diamond).setUserCountry(code);
        vm.stopBroadcast();
    }

    function _lenderOfferParams(address mUsdc, address mWbtc)
        internal
        pure
        returns (LibVaipakam.CreateOfferParams memory)
    {
        return LibVaipakam.CreateOfferParams({
            integrator: address(0),
            lifecycleFlex: 0,
            offerType: LibVaipakam.OfferType.Lender,
            lendingAsset: mUsdc,
            amount: LENDER_AMOUNT_MIN,
            interestRateBps: LENDER_RATE_MIN,
            collateralAsset: mWbtc,
            collateralAmount: LENDER_COLLAT,
            durationDays: DURATION_DAYS,
            assetType: LibVaipakam.AssetType.ERC20,
            tokenId: 0,
            quantity: 0,
            creatorRiskAndTermsConsent: true,
            prepayAsset: mUsdc,
            collateralAssetType: LibVaipakam.AssetType.ERC20,
            collateralTokenId: 0,
            collateralQuantity: 0,
            allowsPartialRepay: false,
            allowsPrepayListing: false,
            allowsParallelSale: false,
            amountMax: LENDER_AMOUNT_MAX,
            interestRateBpsMax: LENDER_RATE_MAX,
            collateralAmountMax: LENDER_COLLAT,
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

    function _borrowerOfferParams(address mUsdc, address mWbtc)
        internal
        pure
        returns (LibVaipakam.CreateOfferParams memory)
    {
        // Borrower is single-fill in Phase 1 — `amountMax == amount`
        // (auto-collapse via 0 also works; spelled out here for clarity).
        return LibVaipakam.CreateOfferParams({
            integrator: address(0),
            lifecycleFlex: 0,
            offerType: LibVaipakam.OfferType.Borrower,
            lendingAsset: mUsdc,
            amount: BORROWER_AMOUNT,
            interestRateBps: BORROWER_RATE_MIN,
            collateralAsset: mWbtc,
            collateralAmount: BORROWER_COLLAT,
            durationDays: DURATION_DAYS,
            assetType: LibVaipakam.AssetType.ERC20,
            tokenId: 0,
            quantity: 0,
            creatorRiskAndTermsConsent: true,
            prepayAsset: mUsdc,
            collateralAssetType: LibVaipakam.AssetType.ERC20,
            collateralTokenId: 0,
            collateralQuantity: 0,
            allowsPartialRepay: false,
            allowsPrepayListing: false,
            allowsParallelSale: false,
            amountMax: BORROWER_AMOUNT,
            interestRateBpsMax: BORROWER_RATE_MAX,
            collateralAmountMax: BORROWER_COLLAT,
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
}
