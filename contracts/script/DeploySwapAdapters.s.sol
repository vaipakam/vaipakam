// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Script} from "forge-std/Script.sol";
import {console} from "forge-std/console.sol";
import {ZeroExAggregatorAdapter} from "../src/adapters/ZeroExAggregatorAdapter.sol";
import {OneInchAggregatorAdapter} from "../src/adapters/OneInchAggregatorAdapter.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {Deployments} from "./lib/Deployments.sol";
import {Signers, Signer} from "./lib/Signers.sol";

/**
 * @title DeploySwapAdapters
 * @notice Per-chain deploy of the Phase 7a aggregator adapters
 *         (ZeroExAggregatorAdapter + OneInchAggregatorAdapter) and
 *         registration with the Diamond's swap-adapter chain via
 *         {AdminFacet.addSwapAdapter}.
 *
 * @dev    Each adapter takes one argument, the one contract its venue's
 *         quotes are settled through, and approves and calls nothing else:
 *           - 0x: the AllowanceHolder,
 *             0x0000000000001fF3684f28c67538d4D072C22734 on every chain we
 *             target. It is the `transaction.to` of every
 *             `/swap/allowance-holder/quote` response, the only kind of 0x
 *             quote the platform asks for. Mantle uses
 *             0x0000000000005E88410CcDFaDe4a5EfaE4b49562.
 *           - 1inch v6: the AggregationRouterV6,
 *             0x111111125421cA6dc452d289314280a0f8842A65.
 *         A constructor refuses an address without code. After this script,
 *         `check-aggregator-targets.mjs` compares a live quote of each
 *         venue with the adapter's `VENUE()`.
 *
 * @dev    Required env vars:
 *           - DEPLOYER_PRIVATE_KEY              : deployer (must hold
 *                                        ADMIN_ROLE on the Diamond
 *                                        for the addSwapAdapter call;
 *                                        on testnets that's typically
 *                                        the same key that ran
 *                                        DeployDiamond.s.sol).
 *
 *         Optional overrides (defaults shown):
 *           - ALLOWANCE_HOLDER_OVERRIDE : default
 *               0x0000000000001fF3684f28c67538d4D072C22734
 *           - ONEINCH_ROUTER_OVERRIDE   : default
 *               0x111111125421cA6dc452d289314280a0f8842A65
 *           - DIAMOND_ADDRESS           : if unset, read from
 *               `contracts/deployments/<chain-slug>/addresses.json`.
 *
 * @dev    What this script does NOT do (intentional):
 *           - Doesn't deploy UniV3Adapter. `DeployUniV3Adapter` does,
 *             from the chain's own router.
 *
 * @dev    The adapters have no owner and no settings (#2743 made the owner
 *         the Diamond's; the setting it governed is gone). Which adapters a
 *         sale may use is the Diamond's registry alone: `addSwapAdapter`,
 *         `removeSwapAdapter`, `setSwapAdapterDisabled`. If a venue moves to
 *         a new contract, a new adapter is deployed and registered there and
 *         the old one removed; until that has waited out the Timelock, that
 *         route's quotes revert and the swap failover tries the next one.
 */
contract DeploySwapAdapters is Script {
    address private constant DEFAULT_ALLOWANCE_HOLDER =
        0x0000000000001fF3684f28c67538d4D072C22734;
    address private constant DEFAULT_ONEINCH_ROUTER =
        0x111111125421cA6dc452d289314280a0f8842A65;

    function run() external {
        Signer memory deployerSigner = Signers.role("DEPLOYER");

        address allowanceHolder = vm.envOr(
            "ALLOWANCE_HOLDER_OVERRIDE",
            DEFAULT_ALLOWANCE_HOLDER
        );
        address oneInchRouter = vm.envOr(
            "ONEINCH_ROUTER_OVERRIDE",
            DEFAULT_ONEINCH_ROUTER
        );

        // Diamond comes from the per-chain deployments JSON written
        // by DeployDiamond.s.sol — same source-of-truth pattern every
        // other Configure / Wire script in this repo uses.
        address diamond = vm.envOr(
            "DIAMOND_ADDRESS",
            Deployments.readDiamond()
        );
        require(
            diamond != address(0),
            "DeploySwapAdapters: Diamond address resolved to zero - run DeployDiamond.s.sol first or set DIAMOND_ADDRESS"
        );

        console.log("DeploySwapAdapters - chain", block.chainid);
        console.log("  Diamond:           ", diamond);
        console.log("  AllowanceHolder:   ", allowanceHolder);
        console.log("  1inch router:      ", oneInchRouter);

        Signers.start(deployerSigner);

        ZeroExAggregatorAdapter zeroExAdapter =
            new ZeroExAggregatorAdapter(allowanceHolder);
        console.log("  ZeroExAggregatorAdapter:  ", address(zeroExAdapter));

        OneInchAggregatorAdapter oneInchAdapter =
            new OneInchAggregatorAdapter(oneInchRouter);
        console.log("  OneInchAggregatorAdapter: ", address(oneInchAdapter));

        // Register both in the Diamond's swap-adapter chain. Order
        // matches the keeper-bot's documented priority (0=ZeroEx,
        // 1=OneInch); operators can later reorder via
        // AdminFacet.reorderSwapAdapters if a different chain ranks
        // 1inch better than 0x.
        AdminFacet(diamond).addSwapAdapter(address(zeroExAdapter));
        AdminFacet(diamond).addSwapAdapter(address(oneInchAdapter));

        vm.stopBroadcast();

        // Readback verification — fail loud if the registration
        // didn't actually take.
        address[] memory registered = AdminFacet(diamond).getSwapAdapters();
        bool foundZeroEx;
        bool foundOneInch;
        for (uint256 i = 0; i < registered.length; i++) {
            if (registered[i] == address(zeroExAdapter)) foundZeroEx = true;
            if (registered[i] == address(oneInchAdapter)) foundOneInch = true;
        }
        require(foundZeroEx, "DeploySwapAdapters: ZeroEx adapter not registered post-deploy");
        require(foundOneInch, "DeploySwapAdapters: OneInch adapter not registered post-deploy");

        console.log("");
        console.log("Done. Diamond.getSwapAdapters() length:", registered.length);
        console.log("");
        console.log("Next steps:");
        console.log("  - Compare a live quote of each venue with the adapters:");
        console.log("    node script/check-aggregator-targets.mjs (DeploymentRunbook, swap adapters).");
    }
}
