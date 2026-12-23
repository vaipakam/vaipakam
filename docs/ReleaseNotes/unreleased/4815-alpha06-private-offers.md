## Alpha06 — Offers to chosen wallets and signed wallet lists (PR #4953)

A lender can save contacts on the device and sign an unlisted offer for one wallet. Anyone with the link can read its terms. Only the named wallet can take it. Each signed offer can fill independently (#4815).

The review checks remaining principal and the lender’s available funding at the same block. It distinguishes an offer tied to a retired deployment from a reusable contact list. Replacing an offer requires confirmed cancellation of the original (#4817).

Signed lists can be shared as files or links. Importers can review a newer version from the same owner without overwriting saved nicknames. Earlier list formats remain local and read-only. Compatibility tests check the published reference files, links and refusal cases (#4834, #4840).
