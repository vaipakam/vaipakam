// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Script} from "forge-std/Script.sol";
import {console} from "forge-std/console.sol";
import {AccessControlFacet} from "../src/facets/AccessControlFacet.sol";
import {Deployments} from "./lib/Deployments.sol";
import {Signers, Signer} from "./lib/Signers.sol";
import {VpfiRegistration} from "./lib/VpfiRegistration.sol";

/**
 * @title ConfigureVPFIToken (VPFI diamond registration — canonical + mirror)
 * @notice One-shot post-deploy script that REGISTERS this chain's VPFI token in
 *         the Diamond's `s.vpfiToken` slot so every token-aware path becomes
 *         live: on the canonical chain it also flips `isCanonicalVpfiChain` true
 *         (enabling `TreasuryFacet.mintVPFI`); on mirror chains it registers the
 *         Burn/Mint `vpfiMirror` and leaves the canonical flag FALSE.
 *
 * @dev #853 Codex P1/P2. `DeployVPFIToken` (canonical) and `DeployCrosschain`
 *      (mirror) deploy the token, but the Diamond only mints/uses VPFI once
 *      `s.vpfiToken` is set — and both setters are ADMIN_ROLE-gated
 *      (`VPFITokenFacet.setVPFIToken` / `setCanonicalVPFIChain`). Because
 *      `DeployDiamond` renounces the deployer's roles at the end of the
 *      contracts phase, this wiring must be a separate ADMIN-key broadcast; it
 *      is folded into `DiamondConfigSpell` so it runs on every configure.
 *
 *      REGISTERS ON EVERY CHAIN — earlier this skipped mirrors, which left
 *      `s.vpfiToken` zero on Arb/OP/BNB even though `DeployCrosschain` had
 *      deployed `vpfiMirror`. Mirror runtime paths key off that slot
 *      (`InteractionRewardsFacet.claimInteractionRewards` reverts when it is
 *      zero; VPFI-lending/collateral guards compare against it), so the local
 *      mirror VPFI was unusable. Now: resolve the token per chain (canonical →
 *      `.vpfiToken`, mirror → `.vpfiMirror`) and `setVPFIToken(token)`
 *      everywhere; only the canonical chain also `setCanonicalVPFIChain(true)`
 *      (mirrors must stay false so they can't mint locally — the LockRelease vs
 *      Burn/Mint split). Matches `DeployCrosschain`'s canonical predicate.
 *
 *      Idempotent — both setters short-circuit when the value is unchanged.
 *
 *      Required env vars:
 *        - ADMIN_PRIVATE_KEY : admin-role key (signs the setter tx(s))
 *      Reads `.diamond` + `.vpfiToken`/`.vpfiMirror` from this chain's
 *      addresses.json.
 */
contract ConfigureVPFIToken is Script {
    function run() external {
        Signer memory adminSigner = Signers.role("ADMIN");
        address diamond = Deployments.readDiamond();
        require(diamond != address(0), "ConfigureVPFIToken: diamond not deployed");

        // This chain's token and role ({VpfiRegistration}). An absent token
        // FAILS LOUD: a missing/corrupt artifact on a normal deploy must NOT
        // silently leave `s.vpfiToken` unset. The `--skip-vpfi` case (no VPFI
        // stack) never reaches this script — `DiamondConfigSpell` skips it as
        // a group when SKIP_VPFI=1 (#857) — so no per-child skip logic is
        // needed here.
        (address token, bool canonical) = VpfiRegistration.resolve();
        VpfiRegistration.requireToken(token, canonical);

        console.log("=== Configure VPFI Token (diamond registration) ===");
        console.log("Chain id:   ", block.chainid);
        console.log("Canonical:  ", canonical);
        console.log("Diamond:    ", diamond);
        console.log("VPFI token: ", token);

        // Pre-flight role check. `setVPFIToken` / `setCanonicalVPFIChain`
        // enforce `onlyRole(ADMIN_ROLE)`; without it the broadcasts revert
        // on-chain with no useful surface. Mirror ConfigureVPFIBuy's pattern.
        address broadcaster = adminSigner.addr;
        require(
            AccessControlFacet(diamond).hasRole(keccak256("ADMIN_ROLE"), broadcaster),
            string.concat(
                "ConfigureVPFIToken: broadcaster ",
                vm.toString(broadcaster),
                " missing ADMIN_ROLE on Diamond"
            )
        );
        console.log("Pre-flight: broadcaster holds ADMIN_ROLE");

        Signers.start(adminSigner);
        // Mirrors keep the canonical flag false, so they cannot mint VPFI
        // locally (they receive bridged supply).
        VpfiRegistration.register(diamond, token, canonical);
        vm.stopBroadcast();

        console.log(
            canonical
                ? "VPFI token registered + canonical flag set."
                : "Mirror VPFI token registered (canonical flag left false)."
        );
    }
}
