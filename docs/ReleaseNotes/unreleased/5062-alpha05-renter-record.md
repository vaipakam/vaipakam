## alpha05 — rental reviews say whether other apps can see the renter (PR #5309)

When an NFT is rented, the owner's vault records who may use it. Some collections
keep their own record of a user, and the vault then writes the renter there too.
Many collections keep none, and an NFT with several copies never does, so a game
or an app outside Vaipakam may not see the renter.

All four rental reviews in alpha05 now say which it is: renting an NFT, asking to
rent one, listing one and taking a renter's request. A running rental's page says
it as well. When the collection could not be asked, the line says that, never "no".

It is information only and never stops a rental. If the collection's answer
changes before the wallet signs, the review shows it as a change. The user guide's
rental pages say the same.

Closes #5062.
