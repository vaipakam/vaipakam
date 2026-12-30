// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/**
 * @title  ProofLedgerVault
 * @notice A user vault reduced to its balance record, for the proofs under
 *         `test/proofs/` (#4188). Its `ledger` entry answers the four calls
 *         the collateral-lien entries and the free-balance rule make through
 *         `LibVaultLedger` as the real vault's ledger code
 *         (`src/vault/VaultLedger.sol`, `src/vault/LibVaultLienRows.sol`,
 *         `src/vault/VaultLoanLiens.sol`) does: `figures` returns the three figures; `adjust` raises or
 *         lowers one, refusing a decrement past the figure; `lienAdjust`
 *         raises or lowers one lien's row and the liened figure with it,
 *         refusing a row that is missing, names another asset or holds less;
 *         `lienEnd` ends a loan's collateral row, refusing any other figure
 *         than the row's.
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
    error LienEndMismatch(uint256 loanId, uint256 held, uint256 stated);
    error LienUnderflow(uint8 class_, uint256 ref, uint256 requested, uint256 available);

    /// @dev One lien's row. `stands` is the real row's class: a collateral row
    ///      stands with nothing under it until `lienEnd`; any other row is
    ///      deleted when its amount reaches zero.
    struct Row {
        address asset;
        uint256 tokenId;
        uint256 amount;
        bool stands;
    }

    bytes4 internal constant LIEN_ADJUST =
        bytes4(keccak256("lienAdjust(uint8,uint256,address,uint256,uint256,bool)"));
    bytes4 internal constant LIEN_END = bytes4(keccak256("lienEnd(uint256,uint256[])"));
    /// @dev `LibVaultLienTypes.COLLATERAL`.
    uint8 internal constant COLLATERAL = 3;
    bytes4 internal constant ADJUST = bytes4(keccak256("adjust(uint8,address,uint256,uint256,bool)"));
    bytes4 internal constant FIGURES = bytes4(keccak256("figures(address,uint256)"));

    mapping(uint8 => mapping(address => mapping(uint256 => uint256))) public fig;
    mapping(uint8 => mapping(uint256 => Row)) public rows;

    function setFigure(uint8 figure, address asset, uint256 tokenId, uint256 v) external {
        fig[figure][asset][tokenId] = v;
    }

    /// @dev Sets one lien's row only; the caller sets the liened figure.
    function setRow(uint8 class_, uint256 ref, address asset, uint256 tokenId, uint256 amount) external {
        rows[class_][ref] = Row(asset, tokenId, amount, true);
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
        if (sel == LIEN_END) {
            _lienEnd(data[4:]);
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
        if (!r.stands) {
            if (!up) revert LienMissing(class_, ref);
            r.asset = asset;
            r.tokenId = tokenId;
            r.stands = true;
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
            if (cur == amount && class_ != COLLATERAL) r.stands = false;
            fig[1][asset][tokenId] = agg - amount;
        }
    }

    /// @dev `VaultLoanLiens.lienEnd` for a lien that is not a basket's.
    function _lienEnd(bytes calldata args) private {
        (uint256 loanId, uint256[] memory left) = abi.decode(args, (uint256, uint256[]));
        require(left.length == 1);
        Row storage r = rows[COLLATERAL][loanId];
        uint256 cur = r.amount;
        if (!r.stands) {
            if (left[0] != 0) revert LienMissing(COLLATERAL, loanId);
            return;
        }
        if (left[0] != cur) revert LienEndMismatch(loanId, cur, left[0]);
        uint256 agg = fig[1][r.asset][r.tokenId];
        if (cur > agg) revert LedgerUnderflow(1, cur, agg);
        fig[1][r.asset][r.tokenId] = agg - cur;
        r.amount = 0;
        r.stands = false;
    }
}

/// @notice An ERC-20 reduced to a settable balance, for the proofs.
contract ProofBalanceToken {
    mapping(address => uint256) public balanceOf;

    function setBalance(address who, uint256 v) external {
        balanceOf[who] = v;
    }
}
