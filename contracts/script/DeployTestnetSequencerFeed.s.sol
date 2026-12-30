// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Script} from "forge-std/Script.sol";
import {console} from "forge-std/console.sol";
import {TestnetChains} from "../src/compliance/TestnetChains.sol";
import {TestnetSequencerFeed} from "../src/oracle/TestnetSequencerFeed.sol";
import {Deployments} from "./lib/Deployments.sol";
import {Signers, Signer} from "./lib/Signers.sol";
import {ArtifactRootBase} from "./lib/ArtifactRoot.sol";

/**
 * @title  DeployTestnetSequencerFeed
 * @notice Deploys a testnet's switchable sequencer uptime feed, owned by the
 *         chain's admin, and records it as `.testnetSequencerFeed`.
 *         `ConfigureOracle`, run after it, puts it in the price guard.
 *
 * @dev    Every mainnet is REFUSED, before a key is read; the contract's own
 *         constructor refuses one too. A recorded feed that has code and this
 *         admin as its owner is kept: its rounds are the history the outage
 *         record follows.
 *
 *         Keys: `DEPLOYER_PRIVATE_KEY` deploys; the admin only owns it.
 *
 *         Run (dry, then with `--broadcast`), before `ConfigureOracle`:
 *           forge script script/DeployTestnetSequencerFeed.s.sol \
 *             --rpc-url "$ARB_SEPOLIA_RPC_URL" [--broadcast --slow]
 */
contract DeployTestnetSequencerFeed is Script, ArtifactRootBase {
    function run() external returns (address feed) {
        require(
            TestnetChains.isTestnet(block.chainid),
            "DeployTestnetSequencerFeed: mainnet refused - a mainnet reads its network's published feed"
        );
        // Before any transaction is collected: it refuses a live broadcast
        // that would record nothing.
        bool writes = Deployments.artifactWritesEnabled();
        Signer memory deployer = Signers.role("DEPLOYER");
        address admin = Signers.role("ADMIN").addr;

        feed = Deployments.readTestnetSequencerFeedOptional();
        if (feed.code.length != 0) {
            require(
                TestnetSequencerFeed(feed).owner() == admin,
                "DeployTestnetSequencerFeed: the recorded feed has another owner - transfer it, or clear the record"
            );
            console.log("Kept the recorded testnet sequencer feed:", feed);
            return feed;
        }
        Signers.start(deployer);
        feed = address(new TestnetSequencerFeed(admin));
        vm.stopBroadcast();
        if (writes) Deployments.writeTestnetSequencerFeed(feed);
        console.log("Testnet sequencer feed:", feed);
        console.log("  owner:", admin);
    }
}
