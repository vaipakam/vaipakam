// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Script, console} from "forge-std/Script.sol";
import {Deployments} from "./lib/Deployments.sol";
import {ArtifactDeploy} from "./lib/ArtifactDeploy.sol";
import {Signers, Signer} from "./lib/Signers.sol";
import {TestnetChains} from "../src/compliance/TestnetChains.sol";
import {IRateReference} from "../src/interfaces/IRateReference.sol";
import {RateReference} from "../src/oracle/reference/RateReference.sol";
import {MockRateSource} from "../src/oracle/reference/MockRateSource.sol";

/**
 * @title  ConfigureRateReference
 * @author Vaipakam Developer Team
 * @notice Gives a TESTNET's rate reference (#3337, `RateReferenceDesign.md`)
 *         a series for each liquid mock lending asset of the faucet rig, so
 *         market-linked rate limits and the term average can be used there. `DeployDiamond` deploys
 *         the reference and seeds the registry pointer, but the reference is
 *         born with no series, and without one every link on an asset is
 *         refused as "reference unavailable".
 *
 *         Testnets only. The design admits no real source in the build:
 *         testnet outside markets are thin and their rates mean nothing, so
 *         each asset reads {SOURCE_COUNT} {MockRateSource}s whose rate the
 *         test admin sets. A mock source refuses to deploy on a mainnet chain
 *         id, and this script refuses one too.
 *
 *         Steps, each skipped when already done so a re-run is harmless:
 *         1. Reuse the mock sources recorded under `.testnetMocks.rateSourceN`,
 *            or deploy and record them.
 *         2. Per asset, set each source's rate: the asset's base rate plus a
 *            small fixed spread, so the median agrees within the tolerance
 *            with every reading counted.
 *         3. Per asset with no series, propose one at the design defaults and,
 *            where the reference's delay is zero (testnets may set 0), open it
 *            at once. With a non-zero delay the script stops after proposing
 *            and prints what to execute later.
 *
 *         What this does NOT do: run the reference's hourly `update`. Until
 *         the keeper's update pass exists and is armed, a series goes stale
 *         three intervals after it opens and the links refuse again
 *         (`permissionless-steps.json`, `RateReference.update` row).
 *
 * @dev    Signer: `ADMIN_PRIVATE_KEY`, the reference's owner (DeployDiamond
 *         passes the admin). Also the sources' owner, so later rate changes
 *         on a testnet are one `setRate` from the same key.
 *         Usage:
 *           forge script script/ConfigureRateReference.s.sol \
 *             --rpc-url $RPC --broadcast --slow
 */
contract ConfigureRateReference is Script {
    /// @notice Sources per asset. The design: three is the floor and holds
    ///         whenever one read fails, so four or five is the sound number.
    uint256 internal constant SOURCE_COUNT = 4;

    // Series settings: the design's defaults (`RateReferenceDesign.md`,
    // settings table).
    uint32 internal constant INTERVAL = 1 hours;
    uint32 internal constant MIN_SPACING = 15 minutes;
    uint16 internal constant STEP_BPS_PER_HOUR = 50;
    uint16 internal constant TOLERANCE_BPS = 300;
    /// @notice The protocol's maximum interest rate (`MAX_INTEREST_BPS`),
    ///         which the design makes the series' ceiling.
    uint16 internal constant CEILING_BPS = 10_000;

    /// @notice Each source's reading relative to the base, in basis points:
    ///         an ordinary spread between markets, all within the tolerance
    ///         of the median.
    int256[SOURCE_COUNT] internal SPREAD_BPS = [int256(-20), int256(0), int256(10), int256(30)];

    struct AssetPlan {
        string label;
        string key;
        uint16 baseBps;
    }

    error NotATestnet(uint256 chainId);
    error NoMockRig();

    function run() external {
        if (!TestnetChains.isTestnet(block.chainid)) revert NotATestnet(block.chainid);
        Signer memory signer = Signers.role("ADMIN");
        address admin = signer.addr;
        RateReference rr = RateReference(Deployments.readRateReference());
        require(rr.owner() == admin, "ConfigureRateReference: the ADMIN signer does not own the rate reference");
        // The sources are recorded under the rig's `.testnetMocks` object,
        // which `DeployTestnetMocks` writes; without it there is nothing to
        // configure either.
        if (Deployments.readTestnetMockOptional("liquidToken2") == address(0)) revert NoMockRig();

        AssetPlan[3] memory plans = _plans();
        address[3] memory assets;
        for (uint256 i; i < plans.length; ++i) {
            assets[i] = Deployments.readTestnetMockOptional(plans[i].key);
        }
        address[SOURCE_COUNT] memory recorded;
        for (uint256 i; i < SOURCE_COUNT; ++i) {
            recorded[i] = Deployments.readTestnetMockOptional(_sourceKey(i));
        }

        Signers.start(signer);
        address[SOURCE_COUNT] memory sources = configure(rr, admin, assets, recorded);
        vm.stopBroadcast();

        for (uint256 i; i < SOURCE_COUNT; ++i) {
            if (sources[i] != recorded[i]) Deployments.writeTestnetMock(_sourceKey(i), sources[i]);
        }
    }

    /// @notice The whole configuration against `rr`, for `assets` in the
    ///         order of {_plans} (a zero entry is skipped), reusing each
    ///         non-zero `recorded` source. Every call is made by the caller of
    ///         this function, which must own `rr`. Writes no artifact.
    /// @return sources The mock sources in use, new ones included.
    function configure(
        RateReference rr,
        address admin,
        address[3] memory assets,
        address[SOURCE_COUNT] memory recorded
    ) public returns (address[SOURCE_COUNT] memory sources) {
        AssetPlan[3] memory plans = _plans();
        for (uint256 i; i < SOURCE_COUNT; ++i) {
            sources[i] = recorded[i] != address(0)
                ? recorded[i]
                : ArtifactDeploy.deploy(type(MockRateSource).name, abi.encode(admin));
        }
        for (uint256 i; i < plans.length; ++i) {
            if (assets[i] == address(0)) {
                console.log("skip (not in the mock rig):", plans[i].label);
                continue;
            }
            _setRates(sources, assets[i], plans[i].baseBps);
            _series(rr, sources, assets[i], plans[i].label);
        }
    }

    function _sourceKey(uint256 i) internal pure returns (string memory) {
        return string.concat("rateSource", vm.toString(i + 1));
    }

    /// @dev Proposed testnet base rates, annual, per liquid mock asset. No
    ///      decision fixes them; they are ordinary figures for each kind of
    ///      asset (a stablecoin, ETH, a volatile token) so the links and the
    ///      term average read plausibly. Change one with the sources' `setRate`.
    function _plans() internal pure returns (AssetPlan[3] memory p) {
        p[0] = AssetPlan({label: "mUSDC", key: "liquidToken2", baseBps: 500});
        p[1] = AssetPlan({label: "mWETH", key: "mWeth", baseBps: 250});
        p[2] = AssetPlan({label: "tLIQ", key: "liquidToken", baseBps: 800});
    }

    function _setRates(address[SOURCE_COUNT] memory sources, address asset, uint16 baseBps) internal {
        for (uint256 i; i < SOURCE_COUNT; ++i) {
            uint256 bps = uint256(int256(uint256(baseBps)) + SPREAD_BPS[i]);
            uint256 rate1e18 = bps * 1e14;
            if (MockRateSource(sources[i]).rateOf(asset) != rate1e18) {
                MockRateSource(sources[i]).setRate(asset, rate1e18);
            }
        }
    }

    /// @return live True when the asset has an open series after this step.
    function _series(RateReference rr, address[SOURCE_COUNT] memory sources, address asset, string memory label)
        internal
        returns (bool live)
    {
        if (rr.newestSeries(asset) != 0) return true;
        bytes32 subject = bytes32(uint256(uint160(asset)));
        if (rr.pendingSeries(asset) == 0) {
            IRateReference.Source[] memory list = new IRateReference.Source[](SOURCE_COUNT);
            for (uint256 i; i < SOURCE_COUNT; ++i) {
                list[i] = IRateReference.Source({reader: sources[i], market: sources[i], marketAssetId: bytes32(0)});
            }
            uint32 id = rr.proposeSeries(
                asset,
                IRateReference.SeriesConfig({
                    sources: list,
                    interval: INTERVAL,
                    minSpacing: MIN_SPACING,
                    stepBpsPerHour: STEP_BPS_PER_HOUR,
                    toleranceBps: TOLERANCE_BPS,
                    ceilingBps: CEILING_BPS
                })
            );
            console.log(string.concat("proposed series for ", label, ":"), id);
        }
        if (rr.delay() != 0) {
            console.log(
                string.concat(
                    label,
                    ": the reference has a delay; run executeChange(OpenSeries, asset) once it passes"
                )
            );
            return false;
        }
        rr.executeChange(IRateReference.Kind.OpenSeries, subject);
        console.log(string.concat("opened series for ", label));
        return true;
    }
}
