// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaultLienTypes} from "./LibVaultLienTypes.sol";

/**
 * @title  LibVaultLedgerStorage
 * @author Vaipakam Developer Team
 * @notice #3379 Stage B3 — a vault's own balance record (VaultOutflowPolicyDesign
 *         §3.7.2 item 1): for each holding, what the platform put into the
 *         vault (`tracked`), how much of it liens hold (`liened`) and how much
 *         is held for a position (`held`). The owner's free figure is what is
 *         left: `tracked - liened - held`, and for an ERC-20 never more than
 *         the vault's own token balance less what liens and held amounts take.
 *         Tokens that arrive unannounced are in no figure.
 * @dev    Lives in each vault's OWN storage (a BeaconProxy), at an ERC-7201
 *         namespace, so the vault's sequential layout is untouched. Written
 *         ONLY by `VaultLedger`, the code every vault delegatecalls for ledger
 *         writes, and by nothing the Diamond can reach any other way. This
 *         replaces the Diamond's own copies of the same figures (the tracked
 *         holding and the encumbered aggregate), which retire: one record, not
 *         two. APPEND-ONLY, like every layout that survives a code change.
 */
library LibVaultLedgerStorage {
    /// @dev keccak256(abi.encode(uint256(keccak256("vaipakam.vault.ledger.v1")) - 1)) & ~bytes32(uint256(0xff))
    bytes32 internal constant SLOT = 0x1f0286bb1f62cc7367079c262481cb4c4cb183f1310bbeab383ea68b6662d600;

    struct Layout {
        /// @notice What the platform put into this vault, per asset and token
        ///         id (one for an ERC-721). Rises by an arrival the platform
        ///         books, falls by an outflow from this vault.
        mapping(address asset => mapping(uint256 tokenId => uint256)) tracked;
        /// @notice The part of `tracked` that liens hold.
        mapping(address asset => mapping(uint256 tokenId => uint256)) liened;
        /// @notice The part of `tracked` held for a position (§3.7.2 item 5),
        ///         which only that position's holder can receive.
        mapping(address asset => mapping(uint256 tokenId => uint256)) held;
        /// @notice #3379 B3 part 2 — one row per lien this vault backs
        ///         (`LibVaultLienTypes`), keyed by class and `ref`. The
        ///         `liened` figure is the sum of these rows plus the liens of
        ///         the families part 3 turns into amounts held for a position.
        mapping(bytes32 key => LibVaultLienTypes.Lien) liens;
        /// @notice #3379 B3 part 2c-3a — per row key of a balance the owner
        ///         keeps, the commitment it stands under and its renewal
        ///         ceiling (`LibVaultLienTypes.Standing`).
        mapping(bytes32 key => LibVaultLienTypes.Standing) standing;
        /// @notice #4537 part B — per row key of a basket's lien, the assets it
        ///         names with their amounts and limits (`LibVaultLienTypes.Leg`);
        ///         empty for every other lien.
        mapping(bytes32 key => LibVaultLienTypes.Leg[]) legs;
        /// @notice #3379 B3 part 2c-3b — per loan this vault's lending balance
        ///         funded, the row and what it gave (`LibVaultLienTypes.Funded`).
        mapping(uint256 loanId => LibVaultLienTypes.Funded) funded;
        /// @notice #3379 B3 part 2c-3b — per lending balance row key, what the
        ///         loans and the advances it funded still owe it: the sum of
        ///         each open funding record's `drew - renewed - advanced` and
        ///         of each `advanceOwed` record's `owed`.
        mapping(bytes32 key => uint256) owedOut;
        /// @notice #3379 B3 part 2c-3b — per loan on whose lender position
        ///         this vault's lending balance funded an advance (#3760), the
        ///         row and the advance principal still out.
        mapping(uint256 loanId => LibVaultLienTypes.AdvanceOwed) advanceOwed;
        /// @notice #4534 — per collateral reserve row key, the owner's refill
        ///         rule (`LibVaultLienTypes.Refill`).
        mapping(bytes32 key => LibVaultLienTypes.Refill) refill;
        /// @notice #4534 — per reserve row key, when it was last refilled
        ///         (kept by the row, not the rule: a new rule resets nothing).
        mapping(bytes32 key => uint64) refilledAt;
        /// @notice #4534 — per asset, the hourly slots of its refill window,
        ///         counted across every row of this vault.
        mapping(address asset => LibVaultLienTypes.RefillHour[25]) refillHours;
        /// @notice #4534 — how many payments this vault has made to its
        ///         recovery address (an escape or a clawback). Each ends every
        ///         refill rule signed before it.
        uint64 recoveryOuts;
        /// @notice VLT-751 — whether money or an NFT was ever recorded here.
        ///         Never cleared: a vault emptied again is not new.
        bool used;
    }

    function layout() internal pure returns (Layout storage l) {
        bytes32 slot = SLOT;
        assembly {
            l.slot := slot
        }
    }

    /// @notice The owner's free figure for one holding by this record alone
    ///         (no token balance cap): `tracked` less what liens and held
    ///         amounts take, floored at zero.
    function freeOf(Layout storage l, address asset, uint256 tokenId) internal view returns (uint256) {
        uint256 t = l.tracked[asset][tokenId];
        uint256 taken = l.liened[asset][tokenId] + l.held[asset][tokenId];
        return t > taken ? t - taken : 0;
    }

    /// @notice #3379 B3 part 2 — the owner's own arrival: a send of an NFT
    ///         the vault's receive hook accepted as the owner's (§3.7.1), or
    ///         a Permit2 pull its commitment named. The one write to this
    ///         record made outside `VaultLedger`, kept here so the figure has
    ///         one code path.
    function raiseTracked(Layout storage l, address asset, uint256 tokenId, uint256 amount) internal {
        l.tracked[asset][tokenId] += amount;
        markUsed(l);
    }

    /// @notice Something was recorded here: the vault is never new again.
    function markUsed(Layout storage l) internal {
        if (!l.used) l.used = true;
    }
}
