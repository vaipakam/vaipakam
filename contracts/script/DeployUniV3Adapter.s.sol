// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Script} from "forge-std/Script.sol";
import {console} from "forge-std/console.sol";
import {UniV3Adapter, IUniswapV3SwapRouter, IUniswapV3SwapRouter02} from "../src/adapters/UniV3Adapter.sol";
import {ISwapAdapter} from "../src/interfaces/ISwapAdapter.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {AccessControlFacet} from "../src/facets/AccessControlFacet.sol";
import {Deployments} from "./lib/Deployments.sol";
import {Signers, Signer} from "./lib/Signers.sol";

/// @dev Minimal metadata surface a Uniswap-V3 periphery SwapRouter exposes,
///      used to preflight the router before wrapping it in an adapter.
interface IUniV3SwapRouterMeta {
    function factory() external view returns (address);
}

/**
 * @title DeployUniV3Adapter
 * @notice Per-chain deploy of the on-chain Uniswap-V3-style DEX swap adapter
 *         ({UniV3Adapter}) and registration with the Diamond's swap-adapter
 *         chain via {AdminFacet.addSwapAdapter}. This is the "own deploy step"
 *         that {DeploySwapAdapters} defers (it ships only the 0x + 1inch
 *         aggregator adapters).
 *
 * @dev    WHY this exists — the aggregator adapters (0x / 1inch) depend on those
 *         projects' off-chain Swap APIs + on-chain Settler/router deployments,
 *         which do NOT cover every chain. BNB *testnet* (97) is the motivating
 *         case: 0x's Swap API covers BNB *mainnet* (56) but not the testnet, and
 *         no 0x Settler/AllowanceHolder is deployed there. `UniV3Adapter` needs
 *         only an on-chain Uniswap-V3-style router, and
 *         PancakeSwap V3 (a Uniswap V3 fork) exposes exactly that — so pointing
 *         this adapter at PancakeSwap V3's SwapRouter gives BNB testnet a fully
 *         on-chain HF-liquidation route with no aggregator dependency.
 *
 *         Two router shapes are supported, told apart by the router's own code:
 *         `SwapRouter`, whose `exactInputSingle` carries a deadline
 *         (0x414bf389; PancakeSwap V3's SwapRouter has it too), and
 *         `SwapRouter02`, which carries none (0x04e45aaf; the only router
 *         Uniswap lists on Base and BNB Chain). The addresses per network are in
 *         the deployment runbook, "Uniswap V3 router per network".
 *
 * @dev    Required env:
 *           - ADMIN_PRIVATE_KEY : the ADMIN_ROLE holder — `addSwapAdapter` is
 *                                 ADMIN_ROLE-gated. This is the same key
 *                                 ConfigureOracle / ConfigureVPFIToken use;
 *                                 after DeployDiamond renounces the deployer's
 *                                 roles the ADMIN key (not the deployer EOA) is
 *                                 the role holder + Diamond owner.
 *           - <CHAIN>_UNISWAP_V3_ROUTER (or bare UNISWAP_V3_ROUTER) : the
 *                                    Uniswap-V3-style SwapRouter this adapter
 *                                    wraps (e.g. PancakeSwap V3 SwapRouter on
 *                                    BNB testnet 0x1b81D678ffb9C0263b24A97847620C99d213eB14).
 *         The Diamond is read chain-aware from this chain's deployments JSON
 *         (no DIAMOND_ADDRESS env override — a stale bare value in a multi-chain
 *         .env would target the wrong chain's Diamond).
 *
 * @dev    Ownership — the adapter has no owner and no setting: its router is
 *         fixed when it is built, so there is nothing to hand over. Only the
 *         Diamond's adapter list decides whether it is used. Idempotency — a re-run
 *         deploys a fresh adapter instance and appends it; the run refuses to
 *         add a second UniswapV3-named adapter so repeated runs are safe no-ops.
 */
contract DeployUniV3Adapter is Script {
    function run() external {
        Signer memory adminSigner = Signers.role("ADMIN");

        address router = _resolveRouter();
        require(
            router != address(0),
            "DeployUniV3Adapter: <CHAIN>_UNISWAP_V3_ROUTER (or UNISWAP_V3_ROUTER) is required"
        );
        require(
            router.code.length > 0,
            "DeployUniV3Adapter: UNISWAP_V3_ROUTER has no bytecode on this chain"
        );

        // Validate the router is a genuine Uniswap-V3-style SwapRouter of the
        // SAME DEX as the oracle's factory — not the SmartRouter / QuoterV2 /
        // migrator / an EOA / a different DEX. On a no-0x chain (BNB testnet) a
        // wrong router would still deploy+register an adapter that ConfigureOracle
        // counts as the liquidation route, then revert on every real
        // exactInputSingle. Two checks:
        //  (1) factory() must equal the configured <CHAIN>_UNISWAP_V3_FACTORY
        //      (same DEX as the oracle's pool-depth gate).
        //  (2) the router's code must hold exactly one of the two
        //      `exactInputSingle` shapes ({_routerKind}); the QuoterV2 (which
        //      also has factory()) exposes quoteExactInputSingle, NOT
        //      exactInputSingle, so this rejects the common "pasted the
        //      quoter" mistake.
        // #862: REQUIRE the configured factory — do NOT let a missing/misspelled
        // <CHAIN>_UNISWAP_V3_FACTORY silently skip the same-DEX check (it's the
        // same var ConfigureOracle uses, so it must be set for a coherent deploy).
        address expectedFactory = _resolveFactory();
        require(
            expectedFactory != address(0),
            "DeployUniV3Adapter: <CHAIN>_UNISWAP_V3_FACTORY (or UNISWAP_V3_FACTORY) is required so the router can be verified against the same DEX the oracle uses"
        );
        try IUniV3SwapRouterMeta(router).factory() returns (address routerFactory) {
            require(
                routerFactory == expectedFactory,
                string.concat(
                    "DeployUniV3Adapter: router.factory() ",
                    vm.toString(routerFactory),
                    " != configured UNISWAP_V3_FACTORY ",
                    vm.toString(expectedFactory),
                    " - wrong router or DEX?"
                )
            );
        } catch {
            revert("DeployUniV3Adapter: router has no factory() - not a Uniswap-V3 SwapRouter");
        }
        UniV3Adapter.RouterKind kind = _routerKind(router);

        // Chain-aware: read THIS chain's addresses.json (like ConfigureOracle /
        // ConfigureVPFIToken). Deliberately NOT `vm.envOr("DIAMOND_ADDRESS", …)`
        // — a stale bare DIAMOND_ADDRESS left in a multi-chain .env would point
        // this at the wrong chain's Diamond.
        address diamond = Deployments.readDiamond();
        require(
            diamond != address(0),
            "DeployUniV3Adapter: Diamond not found in this chain's addresses.json - run DeployDiamond.s.sol first"
        );

        address broadcaster = adminSigner.addr;
        require(
            AccessControlFacet(diamond).hasRole(keccak256("ADMIN_ROLE"), broadcaster),
            string.concat(
                "DeployUniV3Adapter: broadcaster ",
                vm.toString(broadcaster),
                " missing ADMIN_ROLE on Diamond ",
                vm.toString(diamond)
            )
        );

        console.log("DeployUniV3Adapter - chain", block.chainid);
        console.log("  Diamond:     ", diamond);
        console.log("  SwapRouter:  ", router);
        console.log("  Router shape:", kind == UniV3Adapter.RouterKind.SwapRouter ? "SwapRouter" : "SwapRouter02");

        // Idempotency — a UniswapV3-named adapter already registered is a no-op
        // ONLY if it wraps the SAME router we resolved. If it points at a
        // different router (a prior run with a wrong/old env value, or reuse on a
        // chain with a different UniV3-style router), returning cleanly would
        // leave liquidation swaps aimed at the wrong venue while
        // ConfigureOracle's adapter-count check still passes — so FAIL LOUD
        // instead, prompting the operator to remove the stale adapter first.
        address[] memory existing = AdminFacet(diamond).getSwapAdapters();
        for (uint256 i = 0; i < existing.length; i++) {
            if (
                keccak256(bytes(ISwapAdapter(existing[i]).adapterName()))
                    == keccak256(bytes("UniswapV3"))
            ) {
                address existingRouter = UniV3Adapter(existing[i]).ROUTER();
                require(
                    existingRouter == router,
                    string.concat(
                        "DeployUniV3Adapter: a UniswapV3 adapter (",
                        vm.toString(existing[i]),
                        ") is already registered pointing at a DIFFERENT router (",
                        vm.toString(existingRouter),
                        " != ",
                        vm.toString(router),
                        ") - remove it via AdminFacet before re-registering"
                    )
                );
                console.log("  Already registered UniswapV3 adapter (same router):", existing[i]);
                console.log("  Index:", i);
                console.log("  Nothing to do.");
                return;
            }
        }

        Signers.start(adminSigner);
        UniV3Adapter adapter = new UniV3Adapter(router, kind);
        AdminFacet(diamond).addSwapAdapter(address(adapter));
        vm.stopBroadcast();

        console.log("  UniV3Adapter:", address(adapter));

        // Readback — fail loud if the registration didn't take. The index is
        // logged for the operator's record only: the keeper and the app read
        // each adapter's position from `getSwapAdapters()` + `adapterName()` at
        // route-build time (#2468), so no slot is reserved for UniV3 and no
        // off-chain table has to be updated to match it.
        address[] memory registered = AdminFacet(diamond).getSwapAdapters();
        uint256 idx = type(uint256).max;
        for (uint256 i = 0; i < registered.length; i++) {
            if (registered[i] == address(adapter)) idx = i;
        }
        require(idx != type(uint256).max, "DeployUniV3Adapter: adapter not registered post-deploy");

        console.log("");
        console.log("Done. Diamond.getSwapAdapters() length:", registered.length);
        console.log("  UniV3 adapter index:", idx);
        console.log("Record the adapter under `swapAdapters.uniV3` in the chain's addresses.json.");
    }

    /// @dev Resolve the SwapRouter: chain-prefixed `<CHAIN>_UNISWAP_V3_ROUTER`
    ///      first, then a bare `UNISWAP_V3_ROUTER` fallback.
    function _resolveRouter() internal view returns (address) {
        return _resolveChainAddr("UNISWAP_V3_ROUTER");
    }

    /// @dev The oracle's configured v3 factory for this chain — used to confirm
    ///      the router belongs to the same DEX. This is ConfigureOracle's var,
    ///      and both scripts read it under `Deployments.envPrefix()` (#1721),
    ///      so they resolve the same key on every chain. (Before #1721 the two
    ///      prefix maps disagreed on chain 1, `ETHEREUM_` here and `MAINNET_`
    ///      there, and this script carried a fallback for it.)
    function _resolveFactory() internal view returns (address) {
        return _resolveChainAddr("UNISWAP_V3_FACTORY");
    }

    /// @dev Chain-prefixed `<CHAIN>_<key>` first, then bare `<key>` fallback.
    ///      The prefix is `Deployments.envPrefix()`, which matches the wrapper
    ///      scripts' `CCIP_SLUG` (they gate the swap-adapters phase on
    ///      `${CCIP_SLUG}_UNISWAP_V3_ROUTER`, so the variable that triggers
    ///      this deploy is the one it reads).
    function _resolveChainAddr(string memory key) internal view returns (address) {
        address prefixed =
            vm.envOr(string.concat(Deployments.envPrefix(), key), address(0));
        if (prefixed != address(0)) return prefixed;
        return vm.envOr(key, address(0));
    }

    /// @dev Which of the two router shapes `router` has, from its code: the
    ///      first router's `exactInputSingle` carries a deadline (0x414bf389),
    ///      `SwapRouter02`'s does not (0x04e45aaf). Neither or both is refused
    ///      rather than guessed at.
    function _routerKind(address router) internal view returns (UniV3Adapter.RouterKind) {
        bool first = _bytecodeHasSelector(router, IUniswapV3SwapRouter.exactInputSingle.selector);
        bool second = _bytecodeHasSelector(router, IUniswapV3SwapRouter02.exactInputSingle.selector);
        require(
            first != second,
            "DeployUniV3Adapter: the router's code does not hold exactly one exactInputSingle shape (0x414bf389 SwapRouter, 0x04e45aaf SwapRouter02) - not a Uniswap V3 router (Quoter/migrator?)"
        );
        return first ? UniV3Adapter.RouterKind.SwapRouter : UniV3Adapter.RouterKind.SwapRouter02;
    }

    /// @dev True if `sel` (a 4-byte function selector) appears anywhere in the
    ///      contract's runtime bytecode — a heuristic for "the contract exposes
    ///      this function". Runs in the LOCAL script VM (pre-broadcast), so the
    ///      O(codeLen) scan is not gas-metered. Used to tell a real SwapRouter
    ///      (has exactInputSingle) from the QuoterV2 (has quoteExactInputSingle).
    function _bytecodeHasSelector(address a, bytes4 sel) internal view returns (bool) {
        bytes memory code = a.code;
        if (code.length < 4) return false;
        for (uint256 i = 0; i + 4 <= code.length; i++) {
            if (
                code[i] == sel[0] && code[i + 1] == sel[1]
                    && code[i + 2] == sel[2] && code[i + 3] == sel[3]
            ) {
                return true;
            }
        }
        return false;
    }
}
