// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/**
 * @title  MisbehavingPriceSource
 * @notice A Chainlink-shaped feed (and feed registry) whose replies can be
 *         made to fail in each way the price guard's safe read must contain
 *         (#4003): a revert, a revert with a huge reason, no reply, a short
 *         or long reply, a word that does not fit its type, or a call that
 *         burns all the gas it is handed.
 */
contract MisbehavingPriceSource {
    enum Mode {
        Good,
        Revert,
        HugeRevert,
        Empty,
        Short,
        Long,
        Wide,
        Burn
    }

    Mode public roundMode;
    Mode public decimalsMode;
    Mode public registryMode;
    int256 public answer;
    uint256 public updatedAt;
    uint8 public feedDecimals;
    /// @dev What `getFeed` / `getFeedAt` answers for (base, quote).
    mapping(address => mapping(address => address)) public feedFor;

    constructor(int256 answer_, uint256 updatedAt_, uint8 decimals_) {
        answer = answer_;
        updatedAt = updatedAt_;
        feedDecimals = decimals_;
    }

    function setModes(Mode round_, Mode decimals_, Mode registry_) external {
        roundMode = round_;
        decimalsMode = decimals_;
        registryMode = registry_;
    }

    function setRound(int256 answer_, uint256 updatedAt_) external {
        answer = answer_;
        updatedAt = updatedAt_;
    }

    function setFeed(address base, address quote, address feed) external {
        feedFor[base][quote] = feed;
    }

    fallback(bytes calldata data) external returns (bytes memory) {
        bytes4 sel = bytes4(data[:4]);
        // latestRoundData() / getRoundData(uint80)
        if (sel == 0xfeaf968c || sel == 0x9a6fc8f5) {
            return _reply(
                roundMode,
                abi.encode(uint80(1), answer, updatedAt, updatedAt, uint80(1)),
                abi.encode(uint256(1) << 80, answer, updatedAt, updatedAt, uint80(1))
            );
        }
        // decimals()
        if (sel == 0x313ce567) {
            return _reply(decimalsMode, abi.encode(uint256(feedDecimals)), abi.encode(uint256(256)));
        }
        // epoch()
        if (sel == 0x900cf0cf) return abi.encode(uint256(0));
        // getFeed(address,address) / getFeedAt(address,address,uint64)
        (address base, address quote) = abi.decode(data[4:68], (address, address));
        return _reply(
            registryMode, abi.encode(feedFor[base][quote]), abi.encode(uint256(type(uint160).max) + 1)
        );
    }

    function _reply(Mode m, bytes memory good, bytes memory wide) private pure returns (bytes memory) {
        if (m == Mode.Good) return good;
        if (m == Mode.Wide) return wide;
        if (m == Mode.Empty) return "";
        if (m == Mode.Short) {
            bytes memory s = new bytes(good.length - 1);
            for (uint256 i; i < s.length; ++i) s[i] = good[i];
            return s;
        }
        if (m == Mode.Long) return bytes.concat(good, new bytes(64));
        if (m == Mode.Revert) revert("no");
        if (m == Mode.HugeRevert) {
            assembly ("memory-safe") {
                revert(0, 20000)
            }
        }
        // Burn: spend everything the call was handed.
        while (true) {}
        return good;
    }
}

/**
 * @title  GasHogPriceSource
 * @notice A source that answers with a set reply but first spends nearly all
 *         the gas it is handed: the guard's read budget test (#4003) points
 *         every source of a read at one, so each read spends its whole bound.
 */
contract GasHogPriceSource {
    mapping(bytes4 => bytes) private _bySelector;
    mapping(bytes4 => bool) private _hasSelector;
    mapping(bytes32 => bytes) private _byCall;
    mapping(bytes32 => bool) private _hasCall;

    /// @dev Gas left unspent, enough to copy the reply and return.
    uint256 internal constant RESERVE = 4_000;

    function answerSelector(bytes4 sel, bytes calldata reply) external {
        _bySelector[sel] = reply;
        _hasSelector[sel] = true;
    }

    function answerCall(bytes calldata call, bytes calldata reply) external {
        bytes32 k = keccak256(call);
        _byCall[k] = reply;
        _hasCall[k] = true;
    }

    fallback(bytes calldata data) external returns (bytes memory out) {
        bytes32 k = keccak256(data);
        if (_hasCall[k]) out = _byCall[k];
        else if (_hasSelector[bytes4(data[:4])]) out = _bySelector[bytes4(data[:4])];
        else revert();
        while (gasleft() > RESERVE) {}
    }
}

/**
 * @title  ScriptedReplySource
 * @notice A source whose reply to each selector is set byte for byte (PG
 *         shape tests): any shape, a revert, or a reply of a set huge
 *         length. A selector with no script reverts with no data.
 */
contract ScriptedReplySource {
    enum Kind {
        None,
        Reply,
        Revert,
        Huge
    }

    struct Script {
        Kind kind;
        bytes reply;
        uint256 size;
    }

    mapping(bytes4 => Script) private _scripts;

    function reply(bytes4 sel, bytes calldata data) external {
        _scripts[sel] = Script(Kind.Reply, data, 0);
    }

    function fail(bytes4 sel) external {
        _scripts[sel] = Script(Kind.Revert, "", 0);
    }

    /// @dev A successful reply of `size` bytes whose first word is `first`.
    function huge(bytes4 sel, uint256 size) external {
        _scripts[sel] = Script(Kind.Huge, "", size);
    }

    fallback() external {
        bytes4 sel = msg.data.length >= 4 ? bytes4(msg.data[:4]) : bytes4(0);
        Script storage s = _scripts[sel];
        if (s.kind == Kind.Reply) {
            bytes memory r = s.reply;
            assembly ("memory-safe") {
                return(add(r, 32), mload(r))
            }
        }
        if (s.kind == Kind.Huge) {
            uint256 size = s.size;
            assembly {
                mstore(0, 1)
                return(0, size)
            }
        }
        revert();
    }
}
