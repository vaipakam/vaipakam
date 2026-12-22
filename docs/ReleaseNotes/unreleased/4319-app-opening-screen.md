## Thread — The app asks the platform's own screen for each kind of step (#4319)

The platform has two sanctions rules, and the main app now asks the one the contract asks for the step in hand.

The opening screen covers a step that opens a position, takes a new commitment or brings new money into a vault: posting, accepting, matching and filling an offer, renting, refinancing, listing a position for sale, adding VPFI to a vault, adopting a token, a lending slot, a service deposit, and turning on a setting that commits the wallet to more. It covers the platform's own list and a second list where the network has one. The step is refused for a flagged wallet, and for every wallet while a list can't be read. Where a step opens a position for another party, that party is asked about as well.

Every other step asks whether the wallet is barred: withdrawing, claiming, repaying, closing out, moving a position, rewards and funding a reserve. These stay open while the list can't be read, except to a wallet that was confirmed flagged earlier. A wallet flagged only by a second list keeps all of them.

The app says which of the cases applies. An opening that waits because the screen can't be read says so and that repaying and closing stay open; one the app itself could not check says it will check again. The banner on a flagged wallet states the restriction that applies to it: new positions alone, or claims and payouts too.

The banner says when the wider restriction could not be read yet, and claims nothing about it then.

Both answers are read at one block and in one place in the code, and a test keeps it that way. Each is shown as soon as it arrives, so a step waits only for the screen it uses. Advances #4319.

> Caveat: the opening read exists on the contracts this release is built with. An app build with this change needs a deployment that has it, and opens nothing on one that hasn't.
