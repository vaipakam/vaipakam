# @vaipakam/wallet-lists

The shared wallet-list format (#4811): a named list of wallets its owner
signs (EIP-712, `VaipakamWalletList`) and shares as a file or as a link whose
fragment carries the list. Both apps import it, so a list written in one
opens in the other:

- `apps/alpha05` re-exports it from `src/shared/contacts/sharedList.ts`
  (with the lists it keeps on the device), `src/shared/link/fragmentCodec.ts`
  and `src/shared/address/lookalike.ts`;
- `apps/alpha06` imports it directly.

| Entry | Holds |
| --- | --- |
| `.` (`index.ts`) | the signed list: limits, typed data, reading and the refusals, file and link, the signature check |
| `./codec` | the link codec: raw deflate in base64url, with a bounded inflate |
| `./lookalike` | the look-alike rule (first and last three hex digits) |

The format is stated in `apps/alpha05/src/shared/contacts/README.md`, with
worked fixtures beside it (`sharedList.fixtures.json`, checked by
`sharedList.fixtures.test.ts`), and
`apps/alpha05/scripts/wallet-list-interop.test.mjs` checks that a list
passes between the two apps both ways.

## Changing it

A change here changes what both apps write and accept. So:

- run `pnpm --filter @vaipakam/wallet-lists typecheck` and `test`, and the
  alpha05 and alpha06 tests (CI runs all of them);
- a change to what is signed, written or accepted needs a new `WIRE_VERSION`
  and regenerated fixtures, never an edit of version 1 in place: lists
  already shared must still open;
- a change to alpha05's files that rides along goes to alpha05's owner for
  review before merge.
