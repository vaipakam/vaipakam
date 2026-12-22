// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {VaultBeacon} from "../../src/VaultBeacon.sol";
import {ProtocolRegistry} from "../../src/governance/ProtocolRegistry.sol";
import {RegistryKeys} from "../../src/governance/RegistryKeys.sol";
import {PriceGuard} from "../../src/oracle/PriceGuard.sol";
import {VaipakamFeedRegistry} from "../../src/oracle/VaipakamFeedRegistry.sol";
import {DeployDiamond} from "../../script/DeployDiamond.s.sol";
import {AddressPlan} from "../../script/lib/AddressPlan.sol";
import {PositionNFT} from "../../src/PositionNFT.sol";
import {DiamondInterfacesInit} from "../../src/DiamondInterfacesInit.sol";
import {DiamondFacetNames} from "./DiamondFacetNames.sol";
import {DiamondLoupeFacet} from "../../src/facets/DiamondLoupeFacet.sol";
import {AdminFacet} from "../../src/facets/AdminFacet.sol";
import {IVaultTreasuryEndpoint} from "../../src/libraries/LibTreasury.sol";
import {OwnershipFacet} from "../../src/facets/OwnershipFacet.sol";
import {AccessControlFacet} from "../../src/facets/AccessControlFacet.sol";
import {VaultFactoryFacet} from "../../src/facets/VaultFactoryFacet.sol";
import {AggregatorAdapterFactoryFacet} from "../../src/facets/AggregatorAdapterFactoryFacet.sol";
import {LibAccessControl} from "../../src/libraries/LibAccessControl.sol";
import {ConfigFacet} from "../../src/facets/ConfigFacet.sol";
import {VPFIDiscountFacet} from "../../src/facets/VPFIDiscountFacet.sol";
import {RewardAggregatorFacet} from "../../src/facets/RewardAggregatorFacet.sol";
import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";
import {VPFITokenFacet} from "../../src/facets/VPFITokenFacet.sol";
import {RewardCustodyFacet} from "../../src/facets/RewardCustodyFacet.sol";
import {RewardCustodyHolder} from "../../src/RewardCustodyHolder.sol";
import {IVaipakamErrors} from "../../src/interfaces/IVaipakamErrors.sol";

/**
 * @title  DeployDiamondIntegrationTest
 * @notice Issue #72 — the deploy-integration test. Runs the real
 *         `DeployDiamond.run()` end-to-end inside a `forge test` invocation
 *         (env vars stubbed via `vm.setEnv`, addresses.json writes
 *         suppressed via `DEPLOY_SKIP_ARTIFACTS=true`) and asserts the
 *         resulting Diamond against the live loupe — not against a
 *         hand-maintained mirror.
 *
 * @dev    Why this exists, in two findings folded in from the
 *         predeploy-check work (#75):
 *
 *         1. **Selector ownership** — the static `SelectorCoverageTest`
 *            guardrail proves every facet selector is cut into the
 *            Diamond *somewhere*, but it never asserts each selector is
 *            routed to the *correct* facet's address. A cut list could
 *            silently overwrite an earlier facet's selector route and
 *            the static check would still pass. `DeployDiamond.run()`
 *            now contains a per-selector ownership assertion (added in
 *            the same PR as this test) that walks the `cuts[]` array
 *            after diamondCut completes and requires
 *            `loupe.facetAddress(sel) == cut.facetAddress` for every
 *            selector in every cut. This test exercises that assertion
 *            in CI by invoking `run()` directly — so a mis-routed
 *            selector reverts the test, not the testnet deploy.
 *
 *         2. **Derive coverage from the real deploy** — `SelectorCoverageTest`
 *            unions every `_get<Facet>Selectors()` list and checks coverage
 *            against compiled artifact selectors. That is a static check
 *            against the hand-maintained cut lists; it does not exercise
 *            the actual diamondCut. This test does, and additionally walks
 *            the loupe to confirm: facet count matches the cuts array
 *            length, every facet address is non-zero, the diamond is
 *            still paused (#945), ownership and roles are on the configured admin
 *            (post-handover), and the vault implementation is
 *            initialized.
 *
 *         Three reasons this is in `test/deploy/` and not `test/`:
 *
 *           - It is a deploy-sanity check, not a feature test — pre-deploy
 *             gating (`script/predeploy-check.sh`) runs the
 *             `test/deploy/` suite to validate the pipeline.
 *           - It naturally pairs with `FacetSizeLimitTest` (every facet
 *             under EIP-170) and `SelectorCoverageTest` (every facet's
 *             selectors cut) — together they cover size, coverage, and
 *             routing-ownership.
 *           - The runtime cost is high (one full deploy per test
 *             function), so it sits with the other gating tests rather
 *             than with the per-feature unit tests.
 *
 *         Side-effect safety: `DEPLOY_SKIP_ARTIFACTS=true` suppresses
 *         the Step-7 `addresses.json` writes inside `DeployDiamond.run()`,
 *         so the test does not clobber the committed
 *         `deployments/anvil/addresses.json`. The flag is read with
 *         `vm.envOr(..., false)`, so production deploys (which never set
 *         it) write artifacts as before — no behaviour change on any
 *         testnet or mainnet broadcast.
 *
 * @custom:audit-priority HIGH — touches the actual Diamond construction
 *         path. Drift in `run()` (e.g. someone bypassing the per-selector
 *         ownership assertion to "speed up the script") would be caught
 *         here.
 */
contract DeployDiamondIntegrationTest is Test, DiamondFacetNames {
    // ─── Fixtures ─────────────────────────────────────────────────────

    /// @dev Test-stable deployer key. `vm.addr(1)` gives a deterministic
    ///      EOA the test exercises both with-handover and without:
    ///      `_deploy(adminEqDeployer=true)` keeps deployer==admin (no
    ///      handover branch); `_deploy(adminEqDeployer=false)` sets a
    ///      separate admin address so the handover path executes.
    uint256 internal constant DEPLOYER_KEY = 1;

    /// @dev Anything non-deployer for the with-handover path. Address-3
    ///      keeps the value derivable and distinct from any role-zero.
    address internal constant ADMIN_FOR_HANDOVER = address(0xA11CE);

    /// @dev Treasury address. Distinct from admin so a deploy that built the
    ///      vault code with the wrong treasury fails loudly (#3569: the vault
    ///      code's immutable TREASURY is the only copy).
    address internal constant TREASURY = address(0xBEEF);

    // ─── Helpers ──────────────────────────────────────────────────────

    /// @dev Invoke the deploy script's parameterised entry. `adminEqDeployer`
    ///      toggles the post-deploy handover branch: when true, deployer
    ///      keeps every role (anvil / CI single-EOA pattern); when false,
    ///      all roles transfer to `ADMIN_FOR_HANDOVER` and deployer
    ///      renounces them (the testnet / mainnet pattern).
    ///
    ///      Uses `runWith(admin, treasury, deployerKey)` rather than
    ///      `run()` to avoid the env-var race: Foundry runs tests in
    ///      parallel by default, and `vm.setEnv` writes to the PROCESS
    ///      env shared across every thread — two tests calling `run()`
    ///      concurrently with different admins clobber each other's
    ///      `ADMIN_ADDRESS` mid-broadcast. Passing args directly is
    ///      thread-local by construction.
    ///
    ///      `DEPLOY_SKIP_ARTIFACTS` still goes through env (one shared
    ///      string value across every test — no race risk since every
    ///      test wants the same "true"). This skips Step-7
    ///      addresses.json writes so the test does not clobber the
    ///      committed `deployments/anvil/addresses.json`. Production
    ///      deploys never set this; the gate is `vm.envOr(..., false)`.
    function _deploy(bool adminEqDeployer)
        internal
        returns (address diamond, address admin, address deployer)
    {
        deployer = vm.addr(DEPLOYER_KEY);
        admin = adminEqDeployer ? deployer : ADMIN_FOR_HANDOVER;

        // forge-lint: disable-next-line(unsafe-cheatcode)
        vm.setEnv("DEPLOY_SKIP_ARTIFACTS", "true");

        DeployDiamond script = new DeployDiamond();
        script.runWith(admin, TREASURY, DEPLOYER_KEY);
        diamond = script.diamond();
    }

    // ─── #4365. One address on every network ──────────────────────────

    /// @notice The Diamond, the position token contract and the vault beacon
    ///         land at the plan's addresses, equal on two networks with
    ///         different chain ids, and a user's vault has one address on
    ///         both (the Diamond creates it with CREATE2 from the beacon).
    function test_DeployDiamond_SameAddressesOnTwoNetworks() public {
        // forge-lint: disable-next-line(unsafe-cheatcode)
        vm.setEnv("DEPLOY_SKIP_ARTIFACTS", "true");
        uint256 snap = vm.snapshotState();
        address[4] memory a = _deployOn(84532);
        vm.revertToState(snap);
        address[4] memory b = _deployOn(421614);

        address caller = vm.addr(DEPLOYER_KEY);
        assertEq(a[0], b[0], "the Diamond differs between networks");
        assertEq(a[0], AddressPlan.predictOffline(caller, AddressPlan.salt("testnet", "VaipakamDiamond")), "the Diamond is off the plan");
        assertEq(a[1], b[1], "PositionNFT differs between networks");
        assertEq(a[2], b[2], "the vault beacon differs between networks");
        assertEq(a[2], AddressPlan.predictOffline(caller, AddressPlan.salt("testnet", "VaultBeacon")), "the vault beacon is off the plan");
        assertEq(a[3], b[3], "a user's vault differs between networks");
    }

    /// @dev Deploys on `chainId`; returns the Diamond, the position token
    ///      contract, the vault beacon and a user's vault.
    function _deployOn(uint256 chainId) internal returns (address[4] memory out) {
        vm.chainId(chainId);
        DeployDiamond script = new DeployDiamond();
        script.runWith(ADMIN_FOR_HANDOVER, TREASURY, DEPLOYER_KEY);
        out[0] = script.diamond();
        out[1] = AddressPlan.predictOffline(vm.addr(DEPLOYER_KEY), AddressPlan.salt("testnet", "PositionNFT"));
        assertEq(PositionNFT(out[1]).diamond(), out[0], "PositionNFT is not at its planned address");
        out[2] = VaultFactoryFacet(out[0]).getVaultBeacon();
        // The Diamond is born paused (#945) and a pause refuses the public
        // vault creation (VLT-202), so the admin lifts it first, as the
        // deploy's own Step 6z does. The caller's snapshot revert discards it.
        if (AdminFacet(out[0]).paused()) {
            vm.prank(ADMIN_FOR_HANDOVER);
            AdminFacet(out[0]).unpause();
        }
        out[3] = VaultFactoryFacet(out[0]).getOrCreateUserVault(makeAddr("vault-user"));
    }

    // ─── 1. End-to-end deploy succeeds ────────────────────────────────

    /// @notice Deploying with `admin == deployer` (no handover) succeeds
    ///         and the resulting Diamond is loupe-walkable.
    /// @dev    This is the anvil / CI single-EOA path. The per-selector
    ///         ownership assertion inside `run()` runs as part of this
    ///         test — a regression in the cut wiring reverts here.
    function test_DeployDiamond_RunSucceeds_SingleEOA() public {
        (address diamond, address admin, address deployer) = _deploy(true);

        assertTrue(diamond != address(0), "diamond not deployed");
        assertEq(admin, deployer, "single-EOA path: admin should equal deployer");
    }

    /// @notice Deploying with `admin != deployer` runs the handover branch
    ///         and the resulting Diamond is owned by admin, not deployer.
    function test_DeployDiamond_RunSucceeds_WithHandover() public {
        (address diamond, address admin, address deployer) = _deploy(false);

        assertTrue(diamond != address(0), "diamond not deployed");
        assertTrue(admin != deployer, "handover path: admin must differ from deployer");

        // ERC-173 ownership transferred to admin.
        assertEq(
            OwnershipFacet(diamond).owner(),
            admin,
            "post-handover owner should be admin"
        );

        // Every role transferred — deployer holds nothing, admin holds all.
        bytes32[] memory roles = LibAccessControl.grantableRoles();
        AccessControlFacet ac = AccessControlFacet(diamond);
        for (uint256 i = 0; i < roles.length; i++) {
            assertTrue(
                ac.hasRole(roles[i], admin),
                "admin should hold every role post-handover"
            );
            assertFalse(
                ac.hasRole(roles[i], deployer),
                "deployer should hold no role post-handover"
            );
        }
    }

    // ─── 2. Facet count + every cut facet present in the loupe ────────

    /// @notice The live diamond's facet count equals the cuts-array length
    ///         from `DeployDiamond.run()` (currently 36 — the value the
    ///         script's own post-cut-2 assertion enforces). Belt-and-
    ///         suspenders for the in-script require so the same property
    ///         is observable from outside the deploy script.
    function test_DeployedDiamond_HasExactCutFacetCount() public {
        (address diamond,,) = _deploy(true);
        string[189] memory names = cutFacetNames();
        uint256 observed = DiamondLoupeFacet(diamond).facetAddresses().length;
        assertEq(
            observed,
            names.length,
            "loupe facet count must equal cutFacetNames().length"
        );
    }

    /// @notice Every facet address registered by the loupe is non-zero
    ///         and has runtime bytecode at that address. A facet that
    ///         compiled but failed to deploy would surface here as a
    ///         zero-code address.
    function test_DeployedDiamond_EveryFacetAddressHasCode() public {
        (address diamond,,) = _deploy(true);
        address[] memory faddrs = DiamondLoupeFacet(diamond).facetAddresses();
        for (uint256 i = 0; i < faddrs.length; i++) {
            assertTrue(faddrs[i] != address(0), "facet address must be non-zero");
            assertGt(faddrs[i].code.length, 0, "facet must have deployed bytecode");
        }
    }

    /// @notice #730 r7 — the legacy single-call terms-bump selectors must NOT be
    ///         routed. Risk-terms changes are now a two-step commit-reveal; a
    ///         routed `bumpRiskTermsVersion()` / `(bytes32)` (re-introduced, or
    ///         left behind by an upgrade that didn't Remove it) would let
    ///         governance advance the version WITHOUT changing the anchor, reviving
    ///         a stale acceptance ack once a user re-affirms only their tier. This
    ///         automated guard makes the legacy path provably unreachable on every
    ///         built diamond (the concrete equivalent of a Remove migration).
    function test_DeployedDiamond_LegacyTermsBumpSelectorsUnrouted() public {
        (address diamond,,) = _deploy(true);
        assertEq(
            DiamondLoupeFacet(diamond).facetAddress(
                bytes4(keccak256("bumpRiskTermsVersion()"))
            ),
            address(0),
            "legacy bumpRiskTermsVersion() must not be routed"
        );
        assertEq(
            DiamondLoupeFacet(diamond).facetAddress(
                bytes4(keccak256("bumpRiskTermsVersion(bytes32)"))
            ),
            address(0),
            "legacy bumpRiskTermsVersion(bytes32) must not be routed"
        );
    }

    // ─── 3. Selector routing — derived from the LIVE diamond ──────────

    /// @notice Every selector the live diamond actually routes resolves
    ///         back to one of the facet addresses the loupe enumerates
    ///         (consistency between `facets()` and `facetAddress(sel)`).
    /// @dev    This is the "derive coverage from the real deploy" check
    ///         (the second of the two #75 findings folded into #72) — the
    ///         routed-selector set is read from the deployed diamond's
    ///         own loupe, not from any hand-maintained mirror. If a future
    ///         refactor broke the bijection between `facets[i].selectors`
    ///         and `facetAddress(selector)`, that mismatch surfaces here.
    function test_DeployedDiamond_AllRoutedSelectorsResolveConsistently()
        public
    {
        (address diamond,,) = _deploy(true);
        DiamondLoupeFacet loupe = DiamondLoupeFacet(diamond);
        DiamondLoupeFacet.Facet[] memory facets = loupe.facets();

        assertEq(
            facets.length,
            cutFacetNames().length,
            "facets() length must equal cutFacetNames().length"
        );

        // For every (facetAddress, selectors[]) pair the loupe enumerates,
        // each selector must resolve to that same facet address via
        // facetAddress(selector). This catches a half-state where one
        // loupe call says facet F owns selector S but the per-selector
        // lookup returns a different address.
        for (uint256 i = 0; i < facets.length; i++) {
            address fAddr = facets[i].facetAddress;
            bytes4[] memory sels = facets[i].functionSelectors;
            for (uint256 j = 0; j < sels.length; j++) {
                assertEq(
                    loupe.facetAddress(sels[j]),
                    fAddr,
                    "selector resolves to a different facet than facets() reports"
                );
            }
        }
    }

    // ─── 4. Post-deploy initialization landed correctly ───────────────

    /// @notice The diamond is still PAUSED after `run()` completes (#945).
    /// @dev    `VaipakamDiamond.constructor` paused the diamond and the
    ///         deploy no longer unpauses it: the contracts phase runs before
    ///         the price feeds, sanctions screen, swap routes and CCIP lanes
    ///         are configured, so the first unpause belongs to `Launch.s.sol`
    ///         (see `LaunchTest`). A deploy that went live by itself would
    ///         open `createOffer` / `acceptOffer` on an unconfigured Diamond.
    function test_DeployedDiamond_StaysPaused() public {
        (address diamond,,) = _deploy(true);
        assertTrue(
            AdminFacet(diamond).paused(),
            "the deploy must leave the diamond paused; Launch.s.sol unpauses it"
        );
    }

    /// @notice #3569 — the treasury is the vault code's: the beacon's
    ///         implementation fixes TREASURY, the Diamond reads that same
    ///         address, and no setter is routed that could move it.
    function test_DeployedDiamond_TreasuryIsTheVaultCodes() public {
        (address diamond,,) = _deploy(true);
        address impl = VaultBeacon(VaultFactoryFacet(diamond).getVaultBeacon()).implementation();
        assertEq(IVaultTreasuryEndpoint(impl).TREASURY(), TREASURY, "the vault code must fix TREASURY_ADDRESS");
        assertEq(AdminFacet(diamond).getTreasury(), TREASURY, "the Diamond must read the vault code's treasury");
        assertEq(
            DiamondLoupeFacet(diamond).facetAddress(bytes4(keccak256("setTreasury(address)"))),
            address(0),
            "the retired treasury setter must not be routed"
        );
    }

    /// @notice #2752 — the Diamond advertises every interface on the one
    ///         list (`DiamondInterfacesInit`), ERC-165 itself included, and
    ///         every function each claim names is routed. A claim added to
    ///         the list without its functions here fails, so no interface is
    ///         advertised on the strength of the list alone.
    function test_DeployedDiamond_AdvertisesEveryInterfaceItRoutes() public {
        (address diamond,,) = _deploy(true);
        DiamondLoupeFacet loupe = DiamondLoupeFacet(diamond);
        bytes4[] memory ids = new DiamondInterfacesInit().interfaceIds();
        for (uint256 i; i < ids.length; ++i) {
            assertTrue(loupe.supportsInterface(ids[i]), "listed interface not advertised");
            bytes4[] memory fns = _interfaceFunctions(ids[i]);
            assertGt(fns.length, 0, "listed interface has no function table in this test");
            bytes4 xorId;
            for (uint256 j; j < fns.length; ++j) {
                xorId ^= fns[j];
                assertTrue(
                    loupe.facetAddress(fns[j]) != address(0),
                    "advertised interface names an unrouted function"
                );
            }
            assertEq(xorId, ids[i], "function table does not make up the interface id");
        }
        // ERC-165: a compliant contract denies 0xffffffff.
        assertFalse(loupe.supportsInterface(0xffffffff), "0xffffffff must be denied");
    }

    /// @dev The functions of each interface the Diamond may advertise,
    ///      written out independently of `DiamondInterfacesInit`.
    function _interfaceFunctions(bytes4 id) internal pure returns (bytes4[] memory f) {
        if (id == 0x01ffc9a7) { // IERC165
            f = new bytes4[](1);
            f[0] = bytes4(keccak256("supportsInterface(bytes4)"));
        } else if (id == 0x1f931c1c) { // IDiamondCut
            f = new bytes4[](1);
            f[0] = bytes4(keccak256("diamondCut((address,uint8,bytes4[])[],address,bytes)"));
        } else if (id == 0x48e2b093) { // IDiamondLoupe
            f = new bytes4[](4);
            f[0] = bytes4(keccak256("facets()"));
            f[1] = bytes4(keccak256("facetFunctionSelectors(address)"));
            f[2] = bytes4(keccak256("facetAddresses()"));
            f[3] = bytes4(keccak256("facetAddress(bytes4)"));
        } else if (id == 0x7f5828d0) { // IERC173
            f = new bytes4[](2);
            f[0] = bytes4(keccak256("owner()"));
            f[1] = bytes4(keccak256("transferOwnership(address)"));
        } else if (id == 0x80ac58cd) { // IERC721
            f = new bytes4[](9);
            f[0] = bytes4(keccak256("balanceOf(address)"));
            f[1] = bytes4(keccak256("ownerOf(uint256)"));
            f[2] = bytes4(keccak256("safeTransferFrom(address,address,uint256,bytes)"));
            f[3] = bytes4(keccak256("safeTransferFrom(address,address,uint256)"));
            f[4] = bytes4(keccak256("transferFrom(address,address,uint256)"));
            f[5] = bytes4(keccak256("approve(address,uint256)"));
            f[6] = bytes4(keccak256("setApprovalForAll(address,bool)"));
            f[7] = bytes4(keccak256("getApproved(uint256)"));
            f[8] = bytes4(keccak256("isApprovedForAll(address,address)"));
        } else if (id == 0x5b5e139f) { // IERC721Metadata
            f = new bytes4[](3);
            f[0] = bytes4(keccak256("name()"));
            f[1] = bytes4(keccak256("symbol()"));
            f[2] = bytes4(keccak256("tokenURI(uint256)"));
        } else if (id == 0x780e9d63) { // IERC721Enumerable
            f = new bytes4[](3);
            f[0] = bytes4(keccak256("totalSupply()"));
            f[1] = bytes4(keccak256("tokenOfOwnerByIndex(address,uint256)"));
            f[2] = bytes4(keccak256("tokenByIndex(uint256)"));
        } else if (id == 0x2a55205a) { // IERC2981
            f = new bytes4[](1);
            f[0] = bytes4(keccak256("royaltyInfo(uint256,uint256)"));
        } else if (id == 0x4e2312e0) { // IERC1155Receiver
            f = new bytes4[](2);
            f[0] = bytes4(keccak256("onERC1155Received(address,address,uint256,uint256,bytes)"));
            f[1] = bytes4(keccak256("onERC1155BatchReceived(address,address,uint256[],uint256[],bytes)"));
        }
    }

    /// @notice #3204 — Step 5c deploys the vault implementation and the
    ///         VaultBeacon (version 1 current, naming this Diamond) and
    ///         records the beacon on the factory; a vault created afterwards
    ///         is a beacon proxy that runs version 1 and records its owner.
    function test_DeployedDiamond_VaultBeaconInitialized() public {
        (address diamond,,) = _deploy(true);
        VaultBeacon beacon = VaultBeacon(VaultFactoryFacet(diamond).getVaultBeacon());
        assertTrue(address(beacon) != address(0), "vault beacon not recorded");
        assertEq(beacon.diamond(), diamond, "beacon names another Diamond");
        assertEq(beacon.currentVersionId(), 1, "version 1 is not current");
        (address impl, ) = beacon.versionOf(1);
        assertGt(impl.code.length, 0, "vault impl has no code");
        assertEq(beacon.implementation(), impl, "the beacon does not resolve to version 1");
    }

    /// @notice #3893 — the deploy sets the aggregator adapter template once,
    ///         so the storage-layout anchor it writes binds it, and a second
    ///         initialization is refused.
    function test_DeployedDiamond_AggregatorAdapterTemplateInitialized() public {
        (address diamond, address admin,) = _deploy(true);
        address template = AggregatorAdapterFactoryFacet(diamond).aggregatorAdapterTemplate();
        assertTrue(template != address(0), "adapter template not set");
        assertGt(template.code.length, 0, "adapter template has no code");
        vm.prank(admin);
        vm.expectRevert(AggregatorAdapterFactoryFacet.AdapterAlreadyInitialized.selector);
        AggregatorAdapterFactoryFacet(diamond).initializeAdapterImplementation(diamond);
    }

    /// @notice #3272 — Step 5c-ii builds the PriceGuard on the chain's feed
    ///         registry and seeds it as the registry's `PRICE_GUARD` pointer,
    ///         the one write that does not wait. Owner and guardian are the
    ///         admin until the handover; the identity is retail USD keyed by
    ///         the feed registry's own denominators.
    function test_DeployedDiamond_PriceGuardSeededInTheRegistry() public {
        vm.setEnv("DEPLOY_SKIP_ARTIFACTS", "true");
        DeployDiamond script = new DeployDiamond();
        script.runWith(ADMIN_FOR_HANDOVER, TREASURY, DEPLOYER_KEY);
        ProtocolRegistry registry = ProtocolRegistry(script.protocolRegistry());
        PriceGuard guard = PriceGuard(script.priceGuard());
        VaipakamFeedRegistry feeds = VaipakamFeedRegistry(script.feedRegistry());

        assertGt(address(guard).code.length, 0, "no guard");
        assertEq(registry.requirePointer(RegistryKeys.PRICE_GUARD), address(guard), "pointer not seeded");
        (, uint256 pendingAt) = registry.pendingPointer(RegistryKeys.PRICE_GUARD);
        assertEq(pendingAt, 0, "nothing waits");
        // #3391 — the rate reference, the other entry the Diamond reads, is
        // seeded at construction too wherever the chain installs one, so no
        // entry the Diamond reads waits out a delayed add.
        address rateRef = script.rateReference();
        if (rateRef != address(0)) {
            assertEq(registry.requirePointer(RegistryKeys.RATE_REFERENCE), rateRef, "rate reference not seeded");
            (, pendingAt) = registry.pendingPointer(RegistryKeys.RATE_REFERENCE);
            assertEq(pendingAt, 0, "the rate reference waits on nothing");
        }

        assertEq(guard.owner(), ADMIN_FOR_HANDOVER, "owner");
        assertEq(guard.guardian(), ADMIN_FOR_HANDOVER, "guardian");
        assertEq(guard.feedRegistry(), address(feeds), "feed source");
        assertEq(feeds.owner(), ADMIN_FOR_HANDOVER, "feed registry owner");
        assertEq(guard.NUMERAIRE_DENOMINATOR(), feeds.USD(), "numeraire");
        assertEq(guard.ETH_DENOMINATOR(), feeds.ETH(), "eth");
        assertEq(guard.NUMERAIRE_SYMBOL(), bytes32("usd"), "symbol");
        assertTrue(guard.padIsNumeraire(), "retail has no pivot");
        assertEq(guard.delay(), 0, "a testnet starts with no delay");
    }

    /// @notice #1566 slice 4 PR A — a fresh deploy binds a
    ///         `RewardCustodyHolder` built for THIS Diamond. #2910 — and
    ///         routes none of the retired paid-side migration surface (the
    ///         P1-b seed, the slice-4 rebase and their one-shot guards): a
    ///         fresh deploy has no history to import, so the writers are not
    ///         cut at all rather than cut and consumed.
    function test_DeployedDiamond_RewardCustodyHolderBoundAndNoPaidSideMigration()
        public
    {
        (address diamond,,) = _deploy(true);
        address holder = RewardCustodyFacet(diamond).rewardCustodyHolder();
        assertTrue(holder != address(0), "holder not bound");
        assertGt(holder.code.length, 0, "holder has no code");
        assertEq(
            RewardCustodyHolder(holder).DIAMOND(),
            diamond,
            "holder answers to another diamond"
        );
        string[4] memory retired = [
            "rebaseArmedFreshPaid(uint256,uint64)",
            "armedFreshPaidRebased()",
            "seedArmedFreshPaid(uint256,uint64)",
            "armedFreshPaidSeeded()"
        ];
        for (uint256 i; i < retired.length; ++i) {
            assertEq(
                DiamondLoupeFacet(diamond).facetAddress(bytes4(keccak256(bytes(retired[i])))),
                address(0),
                string.concat("retired selector still routed: ", retired[i])
            );
        }
    }

    // ─── 5. Skip-artifacts gate is purely opt-in ──────────────────────

    /// @notice Suppressing artifacts in this test does not leak into any
    ///         subsequent forge test invocation: the env var only lives
    ///         for the duration of the current process, and production
    ///         deploys (which never set it) write artifacts as before.
    /// @dev    Sanity-only — documents the invariant that the gate is
    ///         opt-in. `vm.envOr` returns the default (false) when unset.
    function test_SkipArtifactsGate_DefaultsOff() public {
        // Don't set DEPLOY_SKIP_ARTIFACTS. envOr(..., false) returns
        // false. Smoke-test the helper: a missing env var must read as
        // false, not revert.
        bool skip = vm.envOr("DEPLOY_SKIP_ARTIFACTS_UNSET_SENTINEL", false);
        assertFalse(skip, "envOr should return false for an unset key");
    }

    // ─── #1356 (M2 PR-9) — retail deploy guardrails ───────────────────

    /// @notice #1356 — a FRESH deploy lands in exactly the M2 dark/default
    ///         state the runbook assumes. Each assert is an accidental-set
    ///         alarm for a knob that must only ever move through its M7
    ///         ceremony (pre-live: green-field asserts, no migration
    ///         variants — owner 2026-07-18):
    ///
    ///         1. The VPFI peg is UNSET (`vpfiDiscountWeiPerVpfi == 0`) —
    ///            the retail deploy never prices VPFI; an accidentally-set
    ///            peg would arm the VPFI-payment discount path.
    ///
    ///            #884 — this assert was TRUE and the deployment still ended
    ///            up pegged: it observes a FRESH deploy, and the configure
    ///            phase that ran next invoked `ConfigureVPFIBuy`, which sets
    ///            the peg. A green guardrail described a state the pipeline
    ///            immediately left. The configure step is now opt-in
    ///            (`CONFIGURE_VPFI_PEG=1`), so this assert and the pipeline
    ///            agree.
    ///
    ///            This used to end "no Solidity test can observe that
    ///            branch — it lives in a broadcast script behind an env
    ///            var — so the guarantee rests on the spell, not on this
    ///            file." That was false, and it is the sentence that
    ///            justified shipping the #884 fix with no executable
    ///            coverage. `vm.setEnv` exists and
    ///            {DiamondConfigSpellPegGateTest} now pins BOTH gate values
    ///            directly, so the guarantee rests on a test. Left as a
    ///            correction rather than deleted: an untestability claim is
    ///            the kind that stops the next person from trying.
    ///         2. New-origination fees resolve to the rev-8 freeze:
    ///            LIF 20 bps / yield (treasury) fee 200 bps.
    ///         3. `feeEntitlementEnabled == false` — the joint-cutover gate
    ///            (#1351 + #1353 + #1354 + `D*` armed) as a deploy assert,
    ///            and the Full-tariff coefficient sits at its bounded
    ///            default.
    ///         4. The governor is UNARMED (`armedFromDay == 0`) — arming is
    ///            an M7 ceremony gated on M1b + (Base-only rewards OR M3).
    ///         5. The retired ETH·day tariff knob still reads its default —
    ///            it is unwired for Phase-1 absorption (#1350 supersession)
    ///            and a moved value would mean someone set a dead knob.
    function test_DeployedDiamond_RetailGuardrails_M2Defaults() public {
        (address diamond, address _deployAdmin,) = _deploy(true);

        (uint256 weiPerVpfi, ) =
            VPFIDiscountFacet(diamond).getVPFIDiscountConfig();
        assertEq(weiPerVpfi, 0, "VPFI peg must be UNSET on a fresh deploy");

        assertEq(
            ConfigFacet(diamond).getLoanInitiationFeeBps(),
            20,
            "LIF default must resolve to 20 bps (rev-8 fee freeze)"
        );
        assertEq(
            ConfigFacet(diamond).getTreasuryFeeBps(),
            1000,
            "yield-fee default must resolve to 1000 bps (#3649)"
        );

        // Codex #1411 r1 — the effective getter is
        // `feeEntitlementEnabled && isCanonicalVpfiChain`, and a fresh deploy
        // is not yet canonical, so asserting the getter cold would pass even
        // with the RAW flag accidentally set. Canonicalize first (as the
        // post-deploy ConfigureVPFIToken step does) so the assert observes
        // the raw flag.
        vm.prank(_deployAdmin);
        VPFITokenFacet(diamond).setCanonicalVPFIChain(true);
        (bool feeEntitlementEnabled, uint256 kPerLifYear, ) =
            ConfigFacet(diamond).getFeeEntitlementConfig();
        assertFalse(
            feeEntitlementEnabled,
            "feeEntitlementEnabled must be OFF until the joint M2 cutover"
        );
        assertEq(
            kPerLifYear,
            LibVaipakam.TARIFF_K_PER_LIF_YEAR_DEFAULT,
            "Full-tariff K must sit at its bounded default"
        );

        (uint256 armedFromDay, , , ) =
            RewardAggregatorFacet(diamond).getGovernorCommitState();
        assertEq(armedFromDay, 0, "governor must be UNARMED (M7 ceremony)");

        // #1956 — the retired ETH-day knob is not routed at all any more (this
        // line was its dead-knob alarm while it existed unwired). Asked of the
        // loupe, not by calling it: a routed setter could still revert for want
        // of a role, which would pass a call-based check vacuously.
        assertEq(
            DiamondLoupeFacet(diamond).facetAddress(bytes4(keccak256("setRecycleTariffKPer1e18EthDay(uint256)"))),
            address(0),
            "the retired ETH-day setter must not be routed"
        );
    }
}
