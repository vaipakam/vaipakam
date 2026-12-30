// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Script} from "forge-std/Script.sol";
import {console} from "forge-std/console.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Deployments} from "./lib/Deployments.sol";
import {Signers, Signer} from "./lib/Signers.sol";
import {VpfiRegistration} from "./lib/VpfiRegistration.sol";

/**
 * @title DeployTestnetVPFI
 * @notice Enables the VPFI fee-discount surface on a TESTNET Diamond so
 *         the app `/vpfi` page (tiers, discounts) and the borrower
 *         LIF-rebate path can be reviewed end-to-end. Mirrors
 *         `DeployTestnetMocks` in spirit: an operator-run, reproducible
 *         one-shot that wires + funds dormant machinery.
 *
 *         On a fresh testnet deploy `getVPFIToken()` returns
 *         `address(0)` — VPFI is deployed as a token but NOT registered
 *         in the Diamond, so every discount/tier read is zero and the
 *         `/vpfi` page correctly shows "not available on this chain".
 *         This script:
 *
 *           1. (admin) registers this chain's VPFI token and its role
 *              ({VpfiRegistration}, as `ConfigureVPFIToken` does), so
 *              `getVPFIToken()` is non-zero and the discount machinery
 *              activates; the canonical chain is marked as such, or its
 *              users' tiers would wait for a message from another chain. Tier thresholds (100 / 1,000 / 5,000
 *              / 20,000 VPFI) and tier BPS (10 / 15 / 20 / 24 %) already
 *              have on-chain defaults — no tier config needed.
 *           2. (VPFI source) transfer VPFI from the holder (the treasury
 *              holds the full initial supply on testnet) to up to four
 *              recipient wallets so they can deposit VPFI and climb tiers.
 *
 * @dev   Supported testnets only (84532 / 421614 / 97 / 11155111 /
 *        11155420 / 31337). NEVER a mainnet slug.
 *
 *        Required env:
 *          - ADMIN_PRIVATE_KEY         : holds ADMIN_ROLE on the Diamond.
 *          - VPFI_SOURCE_PRIVATE_KEY   : key of the wallet HOLDING VPFI
 *                                        (the treasury on a fresh testnet
 *                                        deploy). Used only for step 2.
 *        Optional env:
 *          - VPFI_RECIPIENT_1..4       : addresses to fund (each optional).
 *          - VPFI_AMOUNT_EACH          : whole VPFI per recipient
 *                                        (default 25000 → top tier).
 *
 *        Idempotent: setVPFIToken no-ops on an unchanged write;
 *        transfers just top up.
 */
contract DeployTestnetVPFI is Script {
    function run() external {
        uint256 cid = block.chainid;
        require(
            cid == 84532 || cid == 11155111 || cid == 97 || cid == 421614 || cid == 11155420 || cid == 31337,
            "DeployTestnetVPFI: chain not supported"
        );

        Signer memory adminSigner = Signers.role("ADMIN");
        address diamond = Deployments.readDiamond();
        // The same token and role the deploy's configure step gives this chain.
        (address vpfi, bool canonical) = VpfiRegistration.resolve();
        VpfiRegistration.requireToken(vpfi, canonical);

        console.log("=== Enable Testnet VPFI ===");
        console.log("Chain id: ", cid);
        console.log("Diamond:  ", diamond);
        console.log("VPFI:     ", vpfi);
        console.log("Canonical:", canonical);
        console.log("Admin:    ", adminSigner.addr);

        // ── Step 1: admin wiring ───────────────────────────────────────
        Signers.start(adminSigner);
        VpfiRegistration.register(diamond, vpfi, canonical);
        vm.stopBroadcast();
        console.log("Registered VPFI.");

        // ── Step 2: distribute VPFI from the holder ───────────────────
        uint256 amountEach = vm.envOr("VPFI_AMOUNT_EACH", uint256(25000)) * 1e18;
        address[4] memory recips = [
            vm.envOr("VPFI_RECIPIENT_1", address(0)),
            vm.envOr("VPFI_RECIPIENT_2", address(0)),
            vm.envOr("VPFI_RECIPIENT_3", address(0)),
            vm.envOr("VPFI_RECIPIENT_4", address(0))
        ];
        bool anyRecip;
        for (uint256 i; i < 4; ++i) {
            if (recips[i] != address(0)) anyRecip = true;
        }
        if (anyRecip) {
            Signer memory vpfisourceSigner = Signers.role("VPFI_SOURCE");
            address source = vpfisourceSigner.addr;
            console.log("VPFI source (holder):", source, "balance:", IERC20(vpfi).balanceOf(source) / 1e18);
            Signers.start(vpfisourceSigner);
            for (uint256 i; i < 4; ++i) {
                if (recips[i] == address(0)) continue;
                if (IERC20(vpfi).balanceOf(recips[i]) >= amountEach) {
                    console.log("  already funded:", recips[i]);
                    continue;
                }
                IERC20(vpfi).transfer(recips[i], amountEach);
                console.log("  sent VPFI to:", recips[i]);
            }
            vm.stopBroadcast();
        } else {
            console.log("No VPFI_RECIPIENT_* set -- skipped distribution (wiring only).");
        }

        console.log("");
        console.log("VPFI enabled. Verify: cast call <diamond> 'getVPFIToken()(address)'");
        console.log("Recipients can now deposit VPFI in /vpfi to climb tiers");
        console.log("(100/1,000/5,000/20,000 VPFI => 10/15/20/24% fee discount).");
    }
}
