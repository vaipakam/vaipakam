// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/// @title LibTestDataUri
/// @notice Reads the JSON a position token's page is, out of its data URI.
library LibTestDataUri {
    /// @dev Decode a `data:application/json;base64,` URI to its JSON text.
    function decode(string memory uri) internal pure returns (string memory) {
        bytes memory prefix = bytes("data:application/json;base64,");
        bytes memory u = bytes(uri);
        bytes memory body = new bytes(u.length - prefix.length);
        for (uint256 i = 0; i < body.length; ++i) body[i] = u[i + prefix.length];
        return string(_base64Decode(body));
    }

    function _b64Value(bytes1 c) private pure returns (uint8) {
        if (c >= "A" && c <= "Z") return uint8(c) - 65;
        if (c >= "a" && c <= "z") return uint8(c) - 71;
        if (c >= "0" && c <= "9") return uint8(c) + 4;
        if (c == "+") return 62;
        if (c == "/") return 63;
        revert("bad base64");
    }

    function _base64Decode(bytes memory data) private pure returns (bytes memory out) {
        uint256 pad = 0;
        if (data.length > 0 && data[data.length - 1] == "=") pad++;
        if (data.length > 1 && data[data.length - 2] == "=") pad++;
        out = new bytes((data.length / 4) * 3 - pad);
        uint256 o = 0;
        for (uint256 i = 0; i < data.length; i += 4) {
            uint256 n = (uint256(_b64Value(data[i])) << 18) | (uint256(_b64Value(data[i + 1])) << 12)
                | (data[i + 2] == "=" ? 0 : uint256(_b64Value(data[i + 2])) << 6)
                | (data[i + 3] == "=" ? 0 : uint256(_b64Value(data[i + 3])));
            if (o < out.length) out[o++] = bytes1(uint8(n >> 16));
            if (o < out.length) out[o++] = bytes1(uint8(n >> 8));
            if (o < out.length) out[o++] = bytes1(uint8(n));
        }
    }
}
