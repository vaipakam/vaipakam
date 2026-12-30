// src/libraries/LibOwnSpend.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibEncumbrance} from "./LibEncumbrance.sol";
import {LibDepositoryLedger} from "./LibDepositoryLedger.sol";
import {LibReadyBalance} from "./LibReadyBalance.sol";

/**
 * @title LibOwnSpend
 * @notice The one rule for an owner paying a step out of their own vault
 *         balance instead of their wallet (#4211): a vault-paid repayment, a
 *         top-up from the vault, and a purchase in the platform's token.
 * @dev    What may pay is what the owner could withdraw now: the depository
 *         ledger (the owner's own money, see {LibDepositoryLedger}), never
 *         more than the balance free of every lien, reservation and queued
 *         payout. So a loan's collateral, a reserve, an offer's funds, a
 *         claim held for a position holder or a parked leg can never pay,
 *         whether or not a lien covers it. The spend is debited from that
 *         ledger, and a protected account may spend only its Ready balance
 *         (#3344), as every other owner spend of vault balance.
 *         A vault-paid step is the wallet step without the round trip: the
 *         owner can pay from the vault exactly what they could have
 *         withdrawn and paid from the wallet.
 */
library LibOwnSpend {
    /// @notice `owner`'s own vault balance of `asset` (what they could
    ///         withdraw now) is below `needed`.
    error VaultOwnBalanceShort(address owner, address asset, uint256 own, uint256 needed);

    /// @notice What `owner` may pay from its vault in `asset` now.
    function available(address owner, address asset) internal view returns (uint256) {
        return LibDepositoryLedger.withdrawable(owner, asset, 0, LibEncumbrance.vaultFree(owner, true, asset, 0));
    }

    /// @notice What `owner` may pay from its vault in `asset` now, with a
    ///         protected account's Ready limit applied: the most {spend}
    ///         would take. The read a plan sizes a vault-paid step with.
    function spendableNow(address owner, address asset) internal view returns (uint256 own) {
        own = available(owner, asset);
        uint256 ready = LibReadyBalance.spendableViaHost(owner, asset);
        if (ready < own) own = ready;
    }

    /// @notice Take `amount` of `asset` from `owner`'s own vault balance:
    ///         refused above {available}, debited from the depository
    ///         ledger and, for a protected account, from its Ready balance.
    ///         Moves nothing: the caller moves it or liens it.
    function spend(address owner, address asset, uint256 amount) internal {
        uint256 own = available(owner, asset);
        if (own < amount) revert VaultOwnBalanceShort(owner, asset, own, amount);
        LibDepositoryLedger.debit(owner, asset, 0, amount);
        LibReadyBalance.spendViaHost(owner, asset, amount);
    }
}
