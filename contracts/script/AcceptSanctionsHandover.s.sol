// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Script} from "forge-std/Script.sol";
import {console} from "forge-std/console.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {TestnetChains} from "../src/compliance/TestnetChains.sol";
import {Deployments} from "./lib/Deployments.sol";
import {Signers, Signer} from "./lib/Signers.sol";
import {ArtifactRootBase} from "./lib/ArtifactRoot.sol";
import {AdminControl} from "./lib/AdminControl.sol";

/**
 * @title  AcceptSanctionsHandover
 * @notice Takes over, as the admin, the sanctions contracts a fresh TESTNET
 *         deploy carries on from the deployment before it: the recorded
 *         sanctions list and the recorded oracle stand-in. Where the admin
 *         wallet has changed, the admin before it starts each transfer by hand,
 *         and this step completes it.
 *
 * @dev    For each of the two that the chain records, exactly one of:
 *         - the admin already alone controls it ({AdminControl}): nothing is
 *           sent, so an unchanged admin and a repeated run both pass;
 *         - a transfer to the admin is pending: the admin accepts it;
 *         - anything else (another owner with no transfer to this admin, a
 *           transfer to somebody else, an address that answers neither
 *           question): refused by name.
 *         Both are judged before anything is sent, so a refusal sends nothing.
 *
 *         The deploy plan runs this before the contracts phase: every later
 *         sanctions step refuses a contract the admin does not alone control.
 *         The delisting delay contract is not taken over: the plan makes a new
 *         one. No artifact is written; the records do not change.
 *
 *         Key: `ADMIN_PRIVATE_KEY`. Run (dry, then with `--broadcast`):
 *           forge script script/AcceptSanctionsHandover.s.sol \
 *             --rpc-url "$BASE_SEPOLIA_RPC_URL" [--broadcast --slow]
 */
contract AcceptSanctionsHandover is Script, ArtifactRootBase {
    function run() external {
        runWith();
    }

    /// @notice {run}, callable by a test on this contract's own artifact root.
    function runWith() public {
        require(TestnetChains.isTestnet(block.chainid), "AcceptSanctionsHandover: for a test network only");
        Signer memory adminSigner = Signers.role("ADMIN");
        address list = Deployments.readSanctionsListOptional();
        address standIn = Deployments.readSanctionsOracleStandInOptional();

        bool takeList = _pending(list, adminSigner.addr, "SanctionsList");
        bool takeStandIn = _pending(standIn, adminSigner.addr, "sanctions oracle stand-in");
        if (!takeList && !takeStandIn) return;

        Signers.start(adminSigner);
        if (takeList) Ownable2Step(list).acceptOwnership();
        if (takeStandIn) Ownable2Step(standIn).acceptOwnership();
        vm.stopBroadcast();

        if (takeList) AdminControl.requireAloneControls(list, adminSigner.addr, "AcceptSanctionsHandover: SanctionsList");
        if (takeStandIn) AdminControl.requireAloneControls(standIn, adminSigner.addr, "AcceptSanctionsHandover: stand-in");
    }

    /// @dev Whether `target` waits for `admin` to accept it; false when there
    ///      is nothing recorded or nothing left to do, a refusal otherwise.
    function _pending(address target, address admin, string memory what) private view returns (bool) {
        if (target == address(0)) return false;
        if (AdminControl.aloneControls(target, admin)) {
            console.log("Already the admin's alone:", what, target);
            return false;
        }
        (bool ok, address next) = AdminControl.pendingOwnerOf(target);
        require(
            ok && next == admin,
            string.concat(
                "AcceptSanctionsHandover: the recorded ",
                what,
                " is neither the admin's nor being transferred to the admin - its owner starts the transfer to this admin first. Nothing was sent"
            )
        );
        console.log("Accepting:", what, target);
        return true;
    }
}
