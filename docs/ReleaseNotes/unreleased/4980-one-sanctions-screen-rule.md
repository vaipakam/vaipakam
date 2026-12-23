## Thread — One rule for each kind of step the sanctions screen covers (PR pending)

Every step the sanctions screen covers now asks one of two questions, and
every answer is read in one place.

A step that opens something (posting, accepting or matching an offer, taking
a new commitment, bringing new money into a vault, a flash loan's lenders, a
service deposit) asks the whole screen: the platform's own list and, where a
network sets one, a second screen. It is refused when either flags the wallet
or when the screen cannot be read.

Every other step (a withdrawal, a claim, a payment, adding collateral, moving
a position, any close-out, and the paid-notice fee) asks the platform's own
list alone, so a second screen never holds one back. While that list cannot be
read, only a wallet confirmed flagged earlier is refused. Only the own list's
flag is ever recorded as confirmed. The paid-notice fee is still not taken
while the list cannot be read.

An answer counts only when it is one word holding yes or no and comes within a
fixed gas limit. Anything else reads as "cannot be read", and the rules above
decide what that means for the step. A list must answer both questions to be
set, and the launch check and the testnet setup ask the same of it.
The previews of a match or an instruction's fill ask the opening question, as
the step itself does.

Adopting tokens into a vault asks the whole screen about the named source; only
a flag from the own list bans the vault. In a sale of collateral, a flag on an
earlier holder counts only before the offer has become a loan (the seller and the
holder of the offer's token are both screened then, and both are kept in sync); after that the
current holder is the one screened.

ProfileFacet has a new public read, `openingSanctionsStatus`, that answers the
opening question: 0 passes, 1 flagged, 2 cannot be read. `isSanctionedAddress`
gives the same answer as `isRecipientBarred`, for every other step.
