// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/**
 * @title  ProofLedgerVault
 * @notice A user vault reduced to its balance record, for the proofs under
 *         `test/proofs/` (#4188). Its `ledger` entry answers the three calls
 *         the collateral-lien entries and the free-balance rule make through
 *         `LibVaultLedger` as the real vault's ledger code
 *         (`src/vault/VaultLedger.sol`, `src/vault/LibVaultLienRows.sol`)
 *         does: `figures` returns the three figures; `adjust` raises or
 *         lowers one, refusing a decrement past the figure; `lienAdjust`
 *         raises or lowers one lien's row and the liened figure with it,
 *         refusing a row that is missing, names another asset or holds less.
 *         Any other call is refused, so a proof whose code starts using a
 *         new vault entry stops succeeding there; its `reach_` functions are
 *         what makes that loud.
 *
 *         Not modelled: the caller check, the delegatecall shape, the other
 *         vault entries, a lien opened under an owner's accepted commitment
 *         (it checks more and books the same amounts) and basket liens.
 */
contract ProofLedgerVault {
    error LedgerUnderflow(uint8 figure, uint256 requested, uint256 available);

    error LienMissing(uint8 class_, uint256 ref);
    error LienMismatch(uint8 class_, uint256 ref);
    error LienUnderflow(uint8 class_, uint256 ref, uint256 requested, uint256 available);

    /// @dev One lien's row. The real row is deleted when its amount reaches
    ///      zero, so here a row with amount zero is a row that is missing.
    struct Row {
        address asset;
        uint256 tokenId;
        uint256 amount;
    }

    bytes4 internal constant LIEN_ADJUST =
        bytes4(keccak256("lienAdjust(uint8,uint256,address,uint256,uint256,bool)"));
    bytes4 internal constant ADJUST = bytes4(keccak256("adjust(uint8,address,uint256,uint256,bool)"));
    bytes4 internal constant FIGURES = bytes4(keccak256("figures(address,uint256)"));

    mapping(uint8 => mapping(address => mapping(uint256 => uint256))) public fig;
    mapping(uint8 => mapping(uint256 => Row)) public rows;

    function setFigure(uint8 figure, address asset, uint256 tokenId, uint256 v) external {
        fig[figure][asset][tokenId] = v;
    }

    /// @dev Sets one lien's row only; the caller sets the liened figure.
    function setRow(uint8 class_, uint256 ref, address asset, uint256 tokenId, uint256 amount) external {
        rows[class_][ref] = Row(asset, tokenId, amount);
    }

    function ledger(bytes calldata data) external returns (bytes memory) {
        bytes4 sel = bytes4(data[:4]);
        if (sel == FIGURES) {
            (address asset, uint256 tokenId) = abi.decode(data[4:], (address, uint256));
            return abi.encode(fig[0][asset][tokenId], fig[1][asset][tokenId], fig[2][asset][tokenId]);
        }
        if (sel == LIEN_ADJUST) {
            _lienAdjust(data[4:]);
            return "";
        }
        require(sel == ADJUST);
        (uint8 figure, address a, uint256 id, uint256 amount, bool up) =
            abi.decode(data[4:], (uint8, address, uint256, uint256, bool));
        require(figure <= 2);
        uint256 cur = fig[figure][a][id];
        if (up) {
            fig[figure][a][id] = cur + amount;
        } else {
            if (amount > cur) revert LedgerUnderflow(figure, amount, cur);
            fig[figure][a][id] = cur - amount;
        }
        return "";
    }

    /// @dev `LibVaultLienRows.adjust` for a lien that is not a basket's.
    function _lienAdjust(bytes calldata args) private {
        (uint8 class_, uint256 ref, address asset, uint256 tokenId, uint256 amount, bool up) =
            abi.decode(args, (uint8, uint256, address, uint256, uint256, bool));
        if (amount == 0) return;
        Row storage r = rows[class_][ref];
        uint256 cur = r.amount;
        if (cur == 0) {
            if (!up) revert LienMissing(class_, ref);
            r.asset = asset;
            r.tokenId = tokenId;
        } else if (r.asset != asset || r.tokenId != tokenId) {
            revert LienMismatch(class_, ref);
        }
        uint256 agg = fig[1][asset][tokenId];
        if (up) {
            r.amount = cur + amount;
            fig[1][asset][tokenId] = agg + amount;
        } else {
            if (amount > cur) revert LienUnderflow(class_, ref, amount, cur);
            if (amount > agg) revert LedgerUnderflow(1, amount, agg);
            r.amount = cur - amount;
            fig[1][asset][tokenId] = agg - amount;
        }
    }
}

/// @notice An ERC-20 reduced to a settable balance, for the proofs.
contract ProofBalanceToken {
    mapping(address => uint256) public balanceOf;

    function setBalance(address who, uint256 v) external {
        balanceOf[who] = v;
    }
}
