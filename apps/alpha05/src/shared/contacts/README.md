# Contacts and shared wallet lists

This folder holds the reader's own contacts (`contacts.ts`) and shared
wallet lists (`sharedList.ts`, #4811 step 6). This file states the shared
list format so another app can write and read the same lists. The code is
the reference: the format itself (signing, file, link, codec and the
look-alike rule) lives in `packages/wallet-lists`, which alpha05 and alpha06
both import, and `sharedList.ts` adds only what this app keeps on the
device. `sharedList.fixtures.json` holds worked examples that
`sharedList.fixtures.test.ts` checks against it.

A shared list only fills a reader's wallet picker. It gives its owner no
say over anyone's funds, offers or loans, and it authorizes no
transaction. An offer made from it binds its own snapshot of the wallets,
never the list.

## Shared wallet-list format, version 1

### Signed message (EIP-712)

Domain: `{ name: "Vaipakam Wallet List", version: "1" }`. There is no
`chainId` and no `verifyingContract`: a list belongs to no network and no
deployment, so it survives a fresh deploy.

Primary type, with its fields in this order:

```
VaipakamWalletList(address owner,bytes32 listId,string name,uint64 version,uint16 count,bytes32 walletsHash,uint64 issuedAt)
```

| Field | Meaning |
| --- | --- |
| `owner` | The wallet that signs the list. |
| `listId` | 32 random bytes the owner picks once for the list and keeps across versions. |
| `name` | The list's name. |
| `version` | Starts at 1 and goes up with every change the owner publishes. |
| `count` | The number of wallets in the list. |
| `walletsHash` | The hash of the wallets, defined below. |
| `issuedAt` | Unix seconds when this version was signed. |

`walletsHash` is `keccak256(abi.encode(W))`, where `W` is
`tuple(address wallet, string nickname)[]` holding every wallet with the
owner's nickname for it. The entries are sorted by the address in
lowercase hex, ascending, so the same wallets in any order give the same
hash. A nickname is encoded as its UTF-8 bytes.

The fixtures file gives the domain separator, the type string and the type
hash, so an implementation can check those values first.

### Wire form

```json
{
  "v": 1,
  "list": {
    "listId": "0x…",
    "name": "…",
    "owner": "0x…",
    "version": 1,
    "issuedAt": 1800000000,
    "wallets": [{ "wallet": "0x…", "nickname": "…" }]
  },
  "signature": "0x…"
}
```

- `v` is the wire version. Any value other than 1 is refused as
  `version`, and a missing `v` as `malformed`.
- `version` and `issuedAt` are JSON integers no larger than 2^53 − 1.
  `version` must be at least 1 and `issuedAt` at least 0.
- `count` is not sent. The reader takes it from `wallets.length`.
- The wallet order on the wire does not matter, because the hash sorts the
  wallets.

A **file** is the same object with `"format": "vaipakam-shared-list"` added.

A **link** is `https://<app>/list#l=<data>`, where `<data>` is the wire
JSON (UTF-8), compressed with raw deflate (no zlib header) and written in
base64url without padding. The browser never sends the fragment to a
server. A reader stops inflating at 65,536 bytes and refuses anything
longer. Different compressors produce different bytes for the same list,
so compare the lists a link decodes to, never the link text.

### Rules a reader applies

A list that breaks any of these rules is refused as a whole. A rule that
has its own refusal code names it; every other break is `malformed`.

- **Text (name and nickname).** No Unicode normalization is applied. A
  run of whitespace becomes one space and the ends are trimmed, and the
  text must already be in that form: text that would change (a leading,
  trailing or doubled space, a tab or a newline) is refused, never fixed.
  Empty text is refused, so every wallet carries a nickname. Length is
  counted in UTF-16 code units: at most 60 for the name and at most 40 for
  a nickname.
- **Addresses.** Each address is 20 bytes of hex, either checksummed
  (EIP-55) or all one case. A mixed-case address with a bad checksum is
  refused, and so is the zero address. The address is signed in the form
  it is sent, and the `address` type in the hash ignores case.
- **Wallets.** A list holds 1 to 256 wallets (`empty`, `tooMany`).
  - The same address twice, in any case, is refused (`duplicate`).
  - Two addresses that share their first three and last three hex digits
    after the `0x` are refused (`lookalike`), because a reader could not
    tell them apart at a glance.
  - The owner may not list their own wallet (`ownerListed`).
- **List id.** 32 bytes of hex. A reader stores it in lowercase.
- **Signature.** A 65-byte signature is recovered and must give `owner`.
  Otherwise the reader asks its own network. A contract wallet that exists
  there answers through ERC-1271, and an ERC-6492 signature through its
  setup call. When the owner has no account on that network, the list is
  shown as unverified and cannot be imported.

### Versions and identity

A list is known by its `owner` and `listId` together. If a different
signer uses the same `listId`, that is a different list, so it can never
replace someone else's list. Against a list the reader already keeps:

- a lower `version` is refused as stale;
- an equal `version` is the list the reader already has;
- a higher `version` replaces the kept list once the reader has reviewed
  the wallets that were added and removed.

### Nicknames

The owner's nicknames are only suggestions. When a listed wallet is
already in the reader's contacts, the reader's own name for it is kept.

## Moving from another list format

This app reads only `VaipakamWalletList` with wire version 1. A list
signed in another format, for example a `VaipakamWalletDirectory` v2
list, must be signed again in this format; old signatures are not carried
over. To let readers see the new list as the same list, keep its `listId`
and publish it with a `version` higher than any the owner has already
published under that id, so the stale-version check keeps working.

## Fixtures

`sharedList.fixtures.json` is generated by `sharedList.fixtures.test.ts`
with a public development test key that holds nothing (the second default
Anvil account). Never use that key on a live network. The file covers:

- three valid lists, of 1, 3 and 256 wallets. Each list comes with:
  - its wire JSON, `walletsHash`, EIP-712 digest and signature;
  - the link form: the `fragment` and the `link` path, which follows the
    app's origin;
  - the file form, `fileText`, which is exactly what this app writes: the
    wire object with `"format"` added in front.

  The 3-wallet list has unsorted wallets and non-ASCII names.
- the refused lists, each with the code a reader gives.
- the version cases: stale, same and newer.

The test checks the committed file against the code on every run. To
regenerate it after a deliberate format change, run this from
`apps/alpha05`:

```bash
WRITE_SHARED_LIST_FIXTURES=1 pnpm exec vitest run src/shared/contacts/sharedList.fixtures.test.ts
```
