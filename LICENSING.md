# Licensing

<!-- Generated from licensing.json by `node licensing/check-licenses.mjs --write-doc`. Do not edit by hand. -->

Copyright (c) 2026 Rajasekar S P (proprietor of Vaipakam)

The repository is under two licenses. `licensing.json` is the one map of which covers each path, and `licensing/check-licenses.mjs` holds the tree to it in CI and in the pre-deploy check.

## Apache-2.0

The integration surface: ABIs and typed loaders, the platform's own Solidity interfaces, the embedded lending kit and the public data feed's format.

Paths:

- `packages/contracts/`
- `packages/lend-kit/`
- `contracts/src/interfaces/`
- `contracts/src/crosschain/ICrossChainMessenger.sol`
- `docs/PublicDataFeed.md`

Except, under the default license:

- `contracts/src/interfaces/ILaunchGate.sol`: the launch's own call on its readiness gate, built on the gate's BUSL readiness types; not an integration interface.
- `contracts/src/interfaces/ISwapAttemptHost.sol`: a Diamond-internal self-call host built on the BUSL swap library's types; not an integration interface.
- `contracts/src/interfaces/IBasketLegSaleHost.sol`: a Diamond-internal self-call host built on the BUSL basket and swap libraries' types; not an integration interface.

License text: `packages/contracts/LICENSE`, `packages/lend-kit/LICENSE`, `contracts/src/interfaces/LICENSE`, `licensing/Apache-2.0.txt`. Notice: `packages/contracts/NOTICE`, `packages/lend-kit/NOTICE`, `contracts/src/interfaces/NOTICE`.

A `package.json` in this group says `"license": "Apache-2.0"`.

## BUSL-1.1

Everything else: the contracts, the apps, the Workers, the shared library, the docs and the scripts.

Each version changes to GPL-3.0-or-later on its Change Date, four years after that version's release, with the additional term in `licensing/gpl-attribution-term.md`. The Additional Use Grant is written out in `LICENSE`, and any further uses the Licensor grants are listed at https://vaipakam.com/license/grants (served from `licensing/additional-grants.md` on the main branch, a list that can only widen).

It covers every path not named under another license below or listed as an outside copy.

License text: `LICENSE`. Notice: `NOTICE`.

A `package.json` in this group says `"license": "BUSL-1.1"`.

## Rules

- Any SDK package made later goes under Apache-2.0, in its own folder with the Apache-2.0 `LICENSE` and a copy of `NOTICE`.
- Anything an outsider needs to find and run a match lives in the public keeper bot (MIT) or the SDK (Apache-2.0), not only in `apps/keeper`.
- Only Solidity files carry SPDX headers as a rule. TypeScript and JavaScript files take their license from this map, their group `LICENSE` and their package field.
- A Solidity file outside the default license imports only files under its own license, outside copies or excluded dependencies, so it can be taken under that license alone.
- Copies of outside code keep their upstream license and notice, and are never relicensed.
- Each release sets the Change Date in `LICENSE` to its own release day plus four years, in the release commit. The release gate refuses a `v*` tag whose Change Date is not the tagged commit's day (UTC) plus four years.
- The apps show the copyright line from `packages/lib/src/copyright.ts`, which must name the same holder as this map.

## Outside copies

| Path | License | Origin | Notice |
| --- | --- | --- | --- |
| `contracts/src/interfaces/IERC4907.sol` | CC0-1.0 | The EIP-4907 reference interface (https://github.com/rugpullindex/ERC4907) | none needed |
| `contracts/test/mocks/ERC4907Mock.sol` | CC0-1.0 | Adapted from the EIP-4907 reference implementation (https://github.com/rugpullindex/ERC4907) | none needed |
| `contracts/src/vendor/chainlink/FeedRegistryInterface.sol` | MIT | Chainlink's FeedRegistryInterface (@chainlink/contracts), import path changed only | `licensing/third-party/chainlink-MIT.txt` |
| `contracts/script/e2e/ccipV2/MessageV1Codec.sol` | MIT | Copied unmodified from @chainlink/contracts-ccip@2.0.0, contracts/libraries/MessageV1Codec.sol | `licensing/third-party/chainlink-MIT.txt` |
| `contracts/test/mocks/Multicall3Mock.sol` | MIT | Mirrors Multicall3's aggregate3 (https://github.com/mds1/multicall3) | `licensing/third-party/multicall3-MIT.txt` |
| `contracts/src/seaport/ISeaportZone.sol` | MIT | Seaport 1.6's item and zone types and ZoneInterface (https://github.com/ProjectOpenSea/seaport-types), comments rewritten | `licensing/third-party/seaport-MIT.txt` |
| `contracts/src/seaport/ISeaportOrderHash.sol` | MIT | Seaport 1.6's order types and part of ConsiderationInterface (https://github.com/ProjectOpenSea/seaport-types), comments rewritten | `licensing/third-party/seaport-MIT.txt` |
| `contracts/src/seaport/ISeaportMatch.sol` | MIT | Seaport 1.6's advanced-order and fulfillment types and part of ConsiderationInterface (https://github.com/ProjectOpenSea/seaport-types), comments rewritten | `licensing/third-party/seaport-MIT.txt` |

`contracts/lib/` is not covered: git submodules: outside dependencies, each under its own license.
`packages/contracts/scripts/fixtures/` is not covered: inputs to the package's own checker tests; their headers are test data, not a license statement.
