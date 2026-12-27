// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {VPFITokenFacet} from "../../src/facets/VPFITokenFacet.sol";
import {Deployments} from "./Deployments.sol";
import {Vm} from "forge-std/Vm.sol";

/**
 * @title VpfiRegistration
 * @notice Which VPFI token and which role (canonical or mirror) this chain's
 *         Diamond is given, how both are written, and the read-back. Shared by
 *         every script that registers the token: `ConfigureVPFIToken` in the
 *         deploy, `DeployTestnetVPFI` on its own.
 * @dev The role decides more than minting: a Diamond that isn't marked
 *      canonical takes a user's discount tier from what the canonical chain
 *      sent it. A canonical chain left unmarked waits for a message that no
 *      chain sends, so nobody there gets a discount and nothing fails.
 */
library VpfiRegistration {
    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    /// @notice This chain's token and role.
    /// @dev    A named network's role comes from its chain id: canonical hosts
    ///         `.vpfiToken` (the artifact, or `<CHAIN>_VPFI_TOKEN_ADDRESS`), a
    ///         mirror `.vpfiMirror`. A local chain (31337) stands in for
    ///         either, so its record decides: canonical when it has a
    ///         `.vpfiToken`. `token` is zero when none is recorded.
    function resolve() internal view returns (address token, bool canonical) {
        canonical = Deployments.isCanonicalVpfiChainId(block.chainid)
            || (block.chainid == 31337 && Deployments.readVpfiTokenOptional() != address(0));
        if (!canonical) return (Deployments.readVpfiMirrorOptional(), false);
        token = Deployments.readVpfiTokenOptional();
        if (token == address(0)) {
            token = VM.envOr(string.concat(Deployments.envPrefix(), "VPFI_TOKEN_ADDRESS"), address(0));
        }
    }

    /// @notice Refuse when {resolve} found no token, naming the step to run.
    function requireToken(address token, bool canonical) internal pure {
        require(
            token != address(0),
            canonical
                ? "VpfiRegistration: .vpfiToken not deployed (run DeployVPFIToken first)"
                : "VpfiRegistration: .vpfiMirror not deployed (run DeployCrosschain first)"
        );
    }

    /// @notice Write both and read them back. Call inside the admin's broadcast.
    /// @dev    The canonical mark is only ever set, never cleared: a mirror
    ///         that carries it could mint, and {verify} refuses it.
    function register(address diamond, address token, bool canonical) internal {
        VPFITokenFacet(diamond).setVPFIToken(token);
        if (canonical) VPFITokenFacet(diamond).setCanonicalVPFIChain(true);
        verify(diamond, token, canonical);
    }

    /// @notice The Diamond names `token` and has the role `canonical`.
    function verify(address diamond, address token, bool canonical) internal view {
        require(
            VPFITokenFacet(diamond).getVPFIToken() == token,
            "VpfiRegistration: the Diamond does not name this chain's VPFI token"
        );
        require(
            VPFITokenFacet(diamond).isCanonicalVpfiChain() == canonical,
            canonical
                ? "VpfiRegistration: the canonical chain's Diamond is not marked canonical"
                : "VpfiRegistration: a mirror chain's Diamond is marked canonical -- it could mint VPFI; clear the mark first"
        );
    }
}
