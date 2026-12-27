// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Script} from "forge-std/Script.sol";
import {console} from "forge-std/console.sol";
import {VaipakamVestingWallet} from "../src/token/VaipakamVestingWallet.sol";
import {TreasuryFacet} from "../src/facets/TreasuryFacet.sol";
import {VPFITokenFacet} from "../src/facets/VPFITokenFacet.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Deployments} from "./lib/Deployments.sol";
import {EnvNumbers} from "./lib/EnvNumbers.sol";
import {Signers, Signer} from "./lib/Signers.sol";

/**
 * @title DeployFounderVesting
 * @notice Deploys a `VaipakamVestingWallet` (cliff + linear) for a single
 *         grantee — the founder, a developer/team hire, or an early
 *         contributor — and OPTIONALLY mints the VPFI grant into it
 *         (T-600).
 *
 * @dev **Legal gating.** Deploying the wallet is harmless and may be done
 *      any time. *Funding* it (the `mintVPFI` call) is a TGE / genesis-
 *      allocation action that the founder-compensation design
 *      (`docs/DesignsAndPlans/TreasuryAndFounderDistribution.md` §6)
 *      gates on a securities-lawyer sign-off. The mint step therefore
 *      only runs when `CONFIRM_TGE_FUNDING=YES` is explicitly set —
 *      (an explicit confirmation gate, like the one the retired
 *      `TransferAdminToTimelock` script carried).
 *      Without it the script deploys the (empty) wallet and stops.
 *
 *      **One wallet per grantee.** Each wallet is recorded in
 *      `deployments/<chain>/vesting-wallets.json` under its beneficiary, and
 *      a later run reads that record first: the funding run mints into the
 *      wallet the first run created, never into a second one, and refuses
 *      when the record, the wallet and the run's own values disagree or when
 *      the wallet already has its grant. Commit the record with the run that
 *      creates it.
 *
 *      The minting caller (the broadcasting key) must hold `ADMIN_ROLE`
 *      on the Diamond, and the Diamond must be the registered VPFI
 *      minter on the canonical chain (see `TreasuryFacet.mintVPFI`).
 *
 *      Required env vars:
 *        - DEPLOYER_PRIVATE_KEY   : broadcasting key
 *        - VESTING_BENEFICIARY    : grantee address (receives released VPFI)
 *        - VESTING_GRANT_VPFI     : grant size, 18-dec VPFI wei
 *      Optional env vars:
 *        - VESTING_START          : unix start; default = now
 *        - VESTING_DURATION_DAYS  : linear duration; default 1460 (4 yr)
 *        - VESTING_CLIFF_DAYS     : cliff length;   default 365  (1 yr)
 *        - CONFIRM_TGE_FUNDING    : set to "YES" to also mint the grant
 */
contract DeployFounderVesting is Script {
    uint64 internal constant DEFAULT_DURATION_DAYS = 1460; // 4 years
    uint64 internal constant DEFAULT_CLIFF_DAYS = 365; // 1 year

    /// @notice The per-chain record of vesting wallets, by beneficiary.
    string internal constant RECORD = "vesting-wallets.json";

    /// @param beneficiary     The grantee.
    /// @param grantVpfi       The grant, in VPFI wei.
    /// @param start           Vesting start (unix).
    /// @param durationSeconds Linear duration.
    /// @param cliffSeconds    Cliff length.
    /// @param startStated     The operator named the start. A value left to its
    ///                        default says nothing about a wallet that exists,
    ///                        so only a stated one is compared with it.
    /// @param durationStated  As `startStated`, for the duration.
    /// @param cliffStated     As `startStated`, for the cliff.
    struct Grant {
        address beneficiary;
        uint256 grantVpfi;
        uint64 start;
        uint64 durationSeconds;
        uint64 cliffSeconds;
        bool startStated;
        bool durationStated;
        bool cliffStated;
    }

    function run() external returns (address vestingWallet) {
        Signer memory deployerSigner = Signers.role("DEPLOYER");
        Grant memory g;
        g.beneficiary = vm.envAddress("VESTING_BENEFICIARY");
        g.grantVpfi = vm.envUint("VESTING_GRANT_VPFI");
        g.start = EnvNumbers.u64Or("VESTING_START", uint64(vm.getBlockTimestamp()));
        // Read as 32 bits: a number of days that large still fits 64 bits
        // once it is turned into seconds.
        g.durationSeconds = uint64(EnvNumbers.u32Or("VESTING_DURATION_DAYS", uint32(DEFAULT_DURATION_DAYS))) * 1 days;
        g.cliffSeconds = uint64(EnvNumbers.u32Or("VESTING_CLIFF_DAYS", uint32(DEFAULT_CLIFF_DAYS))) * 1 days;
        g.startStated = vm.envExists("VESTING_START");
        g.durationStated = vm.envExists("VESTING_DURATION_DAYS");
        g.cliffStated = vm.envExists("VESTING_CLIFF_DAYS");
        bool fund = keccak256(bytes(vm.envOr("CONFIRM_TGE_FUNDING", string("")))) == keccak256(bytes("YES"));
        return _grant(deployerSigner, g, fund);
    }

    /// @dev Create the grantee's wallet if there is none, and mint the grant
    ///      into the grantee's one wallet when `fund` is set.
    function _grant(Signer memory deployerSigner, Grant memory g, bool fund) internal returns (address vestingWallet) {
        require(g.beneficiary != address(0), "DeployFounderVesting: beneficiary required");
        require(g.grantVpfi > 0, "DeployFounderVesting: grant amount required");
        require(g.cliffSeconds <= g.durationSeconds, "DeployFounderVesting: cliff > duration");

        address diamond;
        if (fund) {
            diamond = Deployments.readDiamond();
            require(diamond != address(0), "DeployFounderVesting: diamond not deployed");
        }

        vestingWallet = _recordedWallet(g.beneficiary);
        bool create = vestingWallet == address(0);
        if (!create) {
            require(
                fund,
                "DeployFounderVesting: vesting-wallets.json already names a wallet for this beneficiary, so no second one is created -- set CONFIRM_TGE_FUNDING=YES to fund the recorded wallet"
            );
            _requireFundable(VaipakamVestingWallet(payable(vestingWallet)), g, diamond);
        }

        console.log("=== Founder / Contributor Vesting Wallet ===");
        console.log("Chain id:        ", block.chainid);
        console.log("Beneficiary:     ", g.beneficiary);
        console.log("Grant (VPFI wei):", g.grantVpfi);
        console.log("Fund now:        ", fund);

        Signers.start(deployerSigner);
        if (create) {
            vestingWallet =
                address(new VaipakamVestingWallet(g.beneficiary, g.start, g.durationSeconds, g.cliffSeconds));
        }
        if (fund) TreasuryFacet(diamond).mintVPFI(vestingWallet, g.grantVpfi);
        vm.stopBroadcast();

        if (create) _record(g, vestingWallet);

        // The wallet's own schedule, not this run's values: they differ when
        // the wallet was created by an earlier run.
        VaipakamVestingWallet w = VaipakamVestingWallet(payable(vestingWallet));
        console.log(create ? "VestingWallet (new):      " : "VestingWallet (recorded): ", vestingWallet);
        console.log("Start:           ", w.start());
        console.log("Duration (s):    ", w.duration());
        console.log("Cliff ends:      ", w.cliff());
        if (fund) {
            console.log("Grant minted into the vesting wallet.");
        } else {
            console.log("Wallet deployed EMPTY. Commit vesting-wallets.json. After the securities-lawyer sign-off,");
            console.log("re-run with CONFIRM_TGE_FUNDING=YES to mint the VPFI grant into this wallet.");
        }
    }

    /// @dev The wallet this chain's record names for `beneficiary`, or zero.
    ///      An entry whose address holds no code is a run whose transaction
    ///      never reached the chain (the record is written in forge's trial
    ///      run), so it counts as none.
    function _recordedWallet(address beneficiary) internal view returns (address wallet) {
        string memory path = Deployments.namedPath(RECORD);
        if (!vm.isFile(path)) return address(0);
        string memory json = vm.readFile(path);
        string memory key = _entry(beneficiary);
        if (!vm.keyExistsJson(json, key)) return address(0);
        wallet = vm.parseJsonAddress(json, string.concat(key, ".wallet"));
        if (wallet.code.length == 0) {
            console.log("The recorded wallet has no code on this chain -- the run that recorded it never landed:", wallet);
            return address(0);
        }
    }

    /// @dev Refuse to mint into a recorded wallet unless it is this grantee's,
    ///      for this grant, on the schedule this run states, and not funded.
    function _requireFundable(VaipakamVestingWallet w, Grant memory g, address diamond) internal view {
        require(w.owner() == g.beneficiary, "DeployFounderVesting: the recorded wallet belongs to another beneficiary");
        string memory json = vm.readFile(Deployments.namedPath(RECORD));
        require(
            vm.parseUint(vm.parseJsonString(json, string.concat(_entry(g.beneficiary), ".grantVpfi"))) == g.grantVpfi,
            "DeployFounderVesting: VESTING_GRANT_VPFI is not the grant recorded for this beneficiary"
        );
        require(
            !g.startStated || w.start() == g.start,
            "DeployFounderVesting: VESTING_START is not the recorded wallet's start"
        );
        require(
            !g.durationStated || w.duration() == g.durationSeconds,
            "DeployFounderVesting: VESTING_DURATION_DAYS is not the recorded wallet's duration"
        );
        require(
            !g.cliffStated || w.cliff() == w.start() + g.cliffSeconds,
            "DeployFounderVesting: VESTING_CLIFF_DAYS is not the recorded wallet's cliff"
        );
        // What it holds plus what it already paid out. A small amount sent in
        // by someone else must not stop the grant, so it is compared with the
        // grant and not with zero.
        address vpfi = VPFITokenFacet(diamond).getVPFIToken();
        require(vpfi != address(0), "DeployFounderVesting: the Diamond names no VPFI token");
        require(
            IERC20(vpfi).balanceOf(address(w)) + w.released(vpfi) < g.grantVpfi,
            "DeployFounderVesting: the recorded wallet already has its grant"
        );
    }

    /// @dev Add `wallet` to the chain's record, keeping every other entry. The
    ///      grant is a string: it can be larger than a JSON number holds.
    function _record(Grant memory g, address wallet) internal {
        string memory path = Deployments.namedPath(RECORD);
        if (!Deployments.artifactWritesEnabled()) {
            console.log("writes are off for this run -- vesting wallet NOT recorded:", path);
            return;
        }
        string memory entry = "vestingWallet";
        vm.serializeAddress(entry, "wallet", wallet);
        entry = vm.serializeString(entry, "grantVpfi", vm.toString(g.grantVpfi));
        string memory all = "vestingWallets";
        if (vm.isFile(path)) vm.serializeJson(all, vm.readFile(path));
        vm.writeJson(vm.serializeString(all, vm.toString(g.beneficiary), entry), path);
        console.log("Vesting wallet recorded:", path);
    }

    /// @dev JSON path of a beneficiary's entry.
    function _entry(address beneficiary) internal pure returns (string memory) {
        return string.concat(".", vm.toString(beneficiary));
    }
}
