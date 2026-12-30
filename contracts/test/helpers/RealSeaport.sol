// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {ISeaportOrderHash, OrderComponents} from "../../src/seaport/ISeaportOrderHash.sol";
import {
    AdvancedOrder,
    ConsiderationItem,
    CriteriaResolver,
    OfferItem,
    OrderParameters,
    OrderType
} from "../../src/seaport/ISeaportMatch.sol";

/// @dev Seaport's `Order`: parameters and the offerer's signature.
struct SeaportOrder {
    OrderParameters parameters;
    bytes signature;
}

/// @dev The Seaport 1.6 entries a buyer or a passer-by uses.
interface ISeaportBuyer {
    function fulfillAdvancedOrder(AdvancedOrder calldata, CriteriaResolver[] calldata, bytes32, address)
        external
        payable
        returns (bool);
    function validate(SeaportOrder[] calldata orders) external returns (bool);
    function getOrderStatus(bytes32 orderHash)
        external
        view
        returns (bool isValidated, bool isCancelled, uint256 totalFilled, uint256 totalSize);
}

/// @dev Seaport's conduit controller.
interface IRealConduitController {
    function createConduit(bytes32 conduitKey, address initialOwner) external returns (address conduit);
    function updateChannel(address conduit, address channel, bool isOpen) external;
}

/**
 * @title  RealSeaport
 * @notice The deployed code of Seaport 1.6 and its conduit controller, placed
 *         at their own addresses from `test/vectors/seaport-1.6-runtime.json`.
 *         A listing test therefore meets the marketplace itself, on every run
 *         and without a network: the order hash it signs, the digest it asks a
 *         contract signer about, the zone calls and the order of its steps.
 */
abstract contract RealSeaport is Test {
    address internal constant SEAPORT = 0x0000000000000068F116a894984e2DB1123eB395;
    address internal constant CONDUIT_CONTROLLER = 0x00000000F9490004C11Cef243f5400493c00Ad63;

    /// @dev Place both contracts and open a conduit Seaport may use. The key
    ///      begins with its creator's address, as the controller demands.
    function _placeSeaport() internal returns (address conduit, bytes32 key) {
        string memory json = vm.readFile("test/vectors/seaport-1.6-runtime.json");
        vm.etch(SEAPORT, vm.parseJsonBytes(json, ".seaport.code"));
        vm.etch(CONDUIT_CONTROLLER, vm.parseJsonBytes(json, ".conduitController.code"));
        key = bytes32((uint256(uint160(address(this))) << 96) | 0xfa);
        conduit = IRealConduitController(CONDUIT_CONTROLLER).createConduit(key, address(this));
        IRealConduitController(CONDUIT_CONTROLLER).updateChannel(conduit, SEAPORT, true);
    }

    /// @dev What Seaport asks a contract signer about: the EIP-712 digest.
    function _digest(bytes32 orderHash) internal view returns (bytes32) {
        (, bytes32 domainSeparator,) = ISeaportOrderHash(SEAPORT).information();
        return keccak256(abi.encodePacked(hex"1901", domainSeparator, orderHash));
    }

    /// @dev The order the platform had Seaport hash between
    ///      `vm.startStateDiffRecording()` and this call: the very terms it
    ///      registered, not a copy built by the test.
    function _registeredOrder(bytes32 orderHash) internal returns (OrderComponents memory c) {
        Vm.AccountAccess[] memory calls = vm.stopAndReturnStateDiff();
        for (uint256 i = calls.length; i > 0; --i) {
            Vm.AccountAccess memory a = calls[i - 1];
            if (a.account != SEAPORT || a.data.length < 4) continue;
            if (bytes4(a.data) != ISeaportOrderHash.getOrderHash.selector) continue;
            c = abi.decode(_tail(a.data), (OrderComponents));
            if (ISeaportOrderHash(SEAPORT).getOrderHash(c) == orderHash) return c;
        }
        revert("no such order was hashed");
    }

    function _parameters(OrderComponents memory c) internal pure returns (OrderParameters memory p) {
        p.offerer = c.offerer;
        p.zone = c.zone;
        p.offer = abi.decode(abi.encode(c.offer), (OfferItem[]));
        p.consideration = abi.decode(abi.encode(c.consideration), (ConsiderationItem[]));
        p.orderType = OrderType(uint8(c.orderType));
        p.startTime = c.startTime;
        p.endTime = c.endTime;
        p.zoneHash = c.zoneHash;
        p.salt = c.salt;
        p.conduitKey = c.conduitKey;
        p.totalOriginalConsiderationItems = c.consideration.length;
    }

    /// @dev Buy the whole order as `by`, who pays through Seaport.
    function _buy(address by, OrderComponents memory c) internal returns (bool) {
        AdvancedOrder memory o = AdvancedOrder(_parameters(c), 1, 1, "", "");
        vm.prank(by);
        return ISeaportBuyer(SEAPORT).fulfillAdvancedOrder(o, new CriteriaResolver[](0), bytes32(0), by);
    }

    /// @dev Record the order as signed on Seaport. Anyone may, and Seaport
    ///      never asks the signer again afterwards.
    function _validate(address by, OrderComponents memory c) internal {
        SeaportOrder[] memory orders = new SeaportOrder[](1);
        orders[0] = SeaportOrder(_parameters(c), "");
        vm.prank(by);
        assertTrue(ISeaportBuyer(SEAPORT).validate(orders), "validated on Seaport");
    }

    function _tail(bytes memory data) private pure returns (bytes memory out) {
        out = new bytes(data.length - 4);
        for (uint256 i; i < out.length; ++i) out[i] = data[i + 4];
    }
}
