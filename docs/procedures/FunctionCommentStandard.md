# The function comment standard

A party who calls the contracts without the app has a function's comment and little else. So every function anyone can call carries a comment with eight parts. Each part is a tag in the compiler's own documentation output, which `contracts/script/check-function-comments.mjs` reads (pre-deploy step 1f2). The design is CanonicalSpecDesign section 13.

| Part | Tag | Holds |
| --- | --- | --- |
| Purpose | `@notice` | What the function does, in one sentence |
| Inputs | `@param` | Each input: its unit (the token's smallest unit, basis points, seconds) and its allowed range |
| Before calling | `@custom:requires` | What must already be true: an approval, the Terms accepted, a vault, a consent. `nothing` when nothing must be |
| Result | `@return`, `@custom:emits` | Each output, and the event that confirms the call (`none` when it emits nothing) |
| Refusals | `@custom:refusals` | The error catalogue's names, separated by spaces: only errors this function can raise |
| Preview | `@custom:preview` | The read-only function that says whether the call would succeed, and why not, by name or by full ABI signature. `none: <why>` puts the action on the gap list |
| Statement | `@custom:statement` | The id of the statement it implements, or the owed form `(OFR owed: what is missing)`. Never a held id |
| Example | `@custom:example` | Placed by a tool from the specification's worked example. Write `owed` until that section has its examples, and never type figures |

A read-only function owes its purpose, inputs, result and statement. A public variable's getter owes its purpose and statement. A function only the platform itself may call owes its purpose, and its statement where one applies. That is a function whose gate tests `msg.sender` against `address(this)` and nothing else, or whose gate `contracts/function-comments.json` names.

## An action's comment

```solidity
/// @notice Lend an amount from your vault into an open borrow request.
/// @param offerId The borrow request to fill.
/// @param amount In the lending token's smallest unit; at most the request's amount left.
/// @custom:requires The Terms accepted, and the amount in your vault.
/// @custom:emits LoanStarted
/// @custom:refusals OfferNotOpen AmountAboveRemaining TermsNotAccepted
/// @custom:preview previewAccept
/// @custom:statement (OFR owed: filling a borrow request)
/// @custom:example owed
```

## What the check does

- **Everywhere:** it refuses a comment that states something wrong. That covers a statement id that is not in `docs/CanonicalSpec/`, is retired or is held, a refusal the function cannot raise, a preview that names no read-only function, an event that is not declared, and a typed example. The compiler already refuses an `@param` for an input that does not exist.
- **In an enforced path** (`enforcedPaths` in `contracts/function-comments.json`): it refuses a function that lacks a part. The refactor adds its new directory there. The code that ships today is in no enforced path, so its missing parts are counted, not refused.
- **The preview gap list** (`contracts/preview-gaps.json`) is generated. It lists every action that names no preview, and the check refuses a stale copy. The ABI export rewrites it, or run `node contracts/script/check-function-comments.mjs --write`.
- `--list <Contract>` prints each function of one contract with its kind and the parts it lacks.

Not compared yet: an input's unit and range against the input table, and an example's figures against the worked example. Each comparison lands with its source.

Comments are not deployed code, so they take no room from a facet. The review ledger's hash leaves them out, so a changed comment reopens no review.
