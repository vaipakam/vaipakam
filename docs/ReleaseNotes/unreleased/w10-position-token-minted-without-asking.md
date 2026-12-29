## Thread — A position token is minted without asking the receiver (PR pending)

A position token goes to its holder in the same step that opens or moves the
position: posting an offer, accepting one, a match, a sale, a takeover, a
handover. The platform mints it without calling the receiving account, so no
code of the receiver runs inside that step.

An account that is a contract and cannot send tokens on still holds its
position. What the position is owed goes to its vault, and it claims the same
way as any other holder. A holder's own transfer to somebody else can still ask
the receiver first, as wallets and marketplaces do today.

The vault adapter for outside aggregators no longer answers the token question
at all. A token sent to it with a safe transfer is refused, and its own lender
positions arrive as before.
