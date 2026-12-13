// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/**
 * @title  AddressPlanFactory — one address per contract on every network (#4365)
 * @notice Deploys a contract at an address that depends only on this factory,
 *         the caller and the salt, never on the contract's code or its
 *         constructor arguments (CREATE3). The deploy scripts use it for the
 *         contracts people see and check (the Diamond, the position token
 *         contract, the vault beacon, the VPFI token, the cross-chain
 *         messenger and the Timelock), so each one sits at the same address on
 *         every mainnet although its constructor arguments and immutables
 *         differ by network.
 *
 *         It has no owner, no admin and no setting. Every salt is bound to its
 *         caller: the address is computed from `keccak256(caller, salt)`, so
 *         nobody but the caller that planned an address can take it.
 *
 *         The factory itself is deployed through the standard keyless CREATE2
 *         deployer at a fixed salt, which sits at one address on every
 *         network, so this factory has one address too, and that address
 *         proves its code.
 *
 * @dev    The address does not prove the code that sits at it, so the launch
 *         check compares each planned contract's runtime code with this
 *         build's. A contract deployed here sees this factory's one-use proxy
 *         as `msg.sender` in its constructor and initializer, so a planned
 *         contract must never read `msg.sender` there
 *         (`script/check-address-plan.mjs` refuses one that does).
 *
 *         The proxy is the usual CREATE3 stub: it CREATEs whatever creation
 *         code it is called with, once (its own nonce starts at 1), so the
 *         deployed address is the first CREATE address of the proxy.
 */
contract AddressPlanFactory {
    /// @dev Creation code of the one-use proxy: it copies its calldata to
    ///      memory and CREATEs it with the value it received.
    ///      `PUSH8 0x363d3d37363d34f0 PUSH1 0 MSTORE PUSH1 8 PUSH1 0x18 RETURN`.
    bytes internal constant PROXY_CREATION_CODE = hex"67363d3d37363d34f03d5260086018f3";
    /// @dev keccak256 of {PROXY_CREATION_CODE}.
    bytes32 internal constant PROXY_CODE_HASH = keccak256(PROXY_CREATION_CODE);

    /// @notice A planned contract was deployed.
    /// @param  caller   who planned it (the salt's owner).
    /// @param  salt     the caller's salt.
    /// @param  deployed where it now sits.
    event PlannedDeploy(address indexed caller, bytes32 indexed salt, address deployed);

    /// @notice The address was already taken: the proxy for this caller and
    ///         salt exists, so the salt has been used.
    error PlannedAddressTaken(address caller, bytes32 salt);
    /// @notice The contract's creation reverted or left no code.
    error PlannedDeployFailed(address caller, bytes32 salt);

    /// @notice Deploy `creationCode` (creation code with its constructor
    ///         arguments appended) at the address planned for the caller and
    ///         `salt`. Any value sent goes to the new contract's constructor.
    /// @return deployed the new contract's address, equal to
    ///         `predict(msg.sender, salt)`.
    function deploy(bytes32 salt, bytes calldata creationCode) external payable returns (address deployed) {
        bytes32 guarded = _guard(msg.sender, salt);
        bytes memory proxyCode = PROXY_CREATION_CODE;
        address proxy;
        assembly ("memory-safe") {
            proxy := create2(0, add(proxyCode, 0x20), mload(proxyCode), guarded)
        }
        if (proxy == address(0)) revert PlannedAddressTaken(msg.sender, salt);

        deployed = _deployedBy(proxy);
        (bool ok,) = proxy.call{value: msg.value}(creationCode);
        if (!ok || deployed.code.length == 0) revert PlannedDeployFailed(msg.sender, salt);
        emit PlannedDeploy(msg.sender, salt, deployed);
    }

    /// @notice Where `caller`'s contract for `salt` sits, deployed or not.
    function predict(address caller, bytes32 salt) external view returns (address) {
        return _deployedBy(_proxyOf(_guard(caller, salt)));
    }

    function _guard(address caller, bytes32 salt) private pure returns (bytes32) {
        return keccak256(abi.encode(caller, salt));
    }

    function _proxyOf(bytes32 guarded) private view returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), guarded, PROXY_CODE_HASH)))));
    }

    /// @dev The first CREATE address of `proxy` (nonce 1): RLP [proxy, 1].
    function _deployedBy(address proxy) private pure returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(hex"d694", proxy, hex"01")))));
    }
}
