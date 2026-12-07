// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/**
 * @title  ProofLedgerVault
 * @notice A user vault reduced to its balance record, for the proofs under
 *         `test/proofs/` (#4188). Its `ledger` entry answers the two calls
 *         the Diamond makes through `LibVaultLedger` exactly as the real
 *         vault's ledger code (`src/vault/VaultLedger.sol`) does: `figures`
 *         returns the three figures, and `adjust` raises or lowers one,
 *         refusing a decrement past the figure. The caller check, the
 *         delegatecall shape and the other vault entries are not modelled.
 */
contract ProofLedgerVault {
    error LedgerUnderflow(uint8 figure, uint256 requested, uint256 available);

    bytes4 internal constant ADJUST = bytes4(keccak256("adjust(uint8,address,uint256,uint256,bool)"));
    bytes4 internal constant FIGURES = bytes4(keccak256("figures(address,uint256)"));

    mapping(uint8 => mapping(address => mapping(uint256 => uint256))) public fig;

    function setFigure(uint8 figure, address asset, uint256 tokenId, uint256 v) external {
        fig[figure][asset][tokenId] = v;
    }

    function ledger(bytes calldata data) external returns (bytes memory) {
        bytes4 sel = bytes4(data[:4]);
        if (sel == FIGURES) {
            (address asset, uint256 tokenId) = abi.decode(data[4:], (address, uint256));
            return abi.encode(fig[0][asset][tokenId], fig[1][asset][tokenId], fig[2][asset][tokenId]);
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
}

/// @notice An ERC-20 reduced to a settable balance, for the proofs.
contract ProofBalanceToken {
    mapping(address => uint256) public balanceOf;

    function setBalance(address who, uint256 v) external {
        balanceOf[who] = v;
    }
}
