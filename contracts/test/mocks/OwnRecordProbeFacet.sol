// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";
import {LibDepositoryLedger} from "../../src/libraries/LibDepositoryLedger.sol";
import {ReadyBalanceFacet} from "../../src/facets/ReadyBalanceFacet.sol";
import {ERC20Mock} from "./ERC20Mock.sol";

/// @title OwnRecordProbeFacet
/// @notice TEST ONLY. Cut into a small test Diamond to move an account's own
///         vault money the way the protocol's steps do, in their order, without
///         a loan: a payment that arrives, a payment the platform takes, and a
///         spend on a protocol step.
contract OwnRecordProbeFacet {
    /// @dev A repayment: the tokens are in the vault first, then the books.
    function probeArrival(address user, address asset, uint256 amount) external {
        ERC20Mock(asset).mint(_vault(user), amount);
        LibVaipakam.recordVaultDeposit(user, asset, 0, amount);
        LibDepositoryLedger.credit(user, asset, 0, amount);
    }

    /// @dev Money that rests in the vault for somebody else.
    function probeForAnother(address user, address asset, uint256 amount) external {
        ERC20Mock(asset).mint(_vault(user), amount);
        LibVaipakam.recordVaultDeposit(user, asset, 0, amount);
    }

    /// @dev A payment in the platform's token: it leaves, the books follow.
    function probeFee(address user, address asset, uint256 amount) external {
        ERC20Mock(asset).burn(_vault(user), amount);
        LibVaipakam.recordVaultWithdraw(user, asset, 0, amount);
        LibDepositoryLedger.capAtFree(user, asset);
    }

    /// @dev A spend site: own record, Ready, then the tokens leave.
    function probeSpend(address user, address asset, uint256 amount) external {
        LibDepositoryLedger.debit(user, asset, 0, amount);
        ReadyBalanceFacet(address(this)).spendReady(user, asset, amount);
        ERC20Mock(asset).burn(_vault(user), amount);
        LibVaipakam.recordVaultWithdraw(user, asset, 0, amount);
    }

    function probeOwn(address user, address asset) external view returns (uint256) {
        return LibDepositoryLedger.holding(user, asset, 0);
    }

    /// @dev The platform's record of the account's delay as before a raise it
    ///      never heard of: the vault's own delay is untouched.
    function probeForgetTheRaise(address user, uint32 delay) external {
        LibVaipakam.ProtectedAccount storage a = LibVaipakam.storageSlot().protectedAccount[user];
        a.delaySeconds = delay;
        delete a.lastRaise;
    }

    function selectors() external pure returns (bytes4[] memory s) {
        s = new bytes4[](6);
        s[0] = this.probeArrival.selector;
        s[1] = this.probeForAnother.selector;
        s[2] = this.probeFee.selector;
        s[3] = this.probeSpend.selector;
        s[4] = this.probeOwn.selector;
        s[5] = this.probeForgetTheRaise.selector;
    }

    function _vault(address user) private view returns (address) {
        return LibVaipakam.storageSlot().userVaipakamVaults[user];
    }
}
