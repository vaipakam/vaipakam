## Thread — Contacts on this device (alpha05, part 1 of #4811)

The app now keeps a list of contacts: wallets the reader deals with, each under a nickname of their own. The list lives only in this browser on this device. Nothing about it is sent anywhere, the app keeps no copy, and Settings › Contacts says so first, together with the fact that clearing the browser's data removes it. Moving the list is the reader's own step: export it to a file and import that file elsewhere. A browser that refuses to store it keeps it for the visit only, and the page says that too.

Saving a contact checks the address the way the app's other wallet fields do. A broken checksum, something that is not an address, the zero address, the connected wallet and an address already saved are refused. So is an address that starts and ends like a saved contact without being it, with no way past, because address poisoning relies on exactly that likeness. A nickname used twice is allowed with a warning. An import shows every contact it would add and every row it leaves out with the reason before anything is saved.

The private offer ticket now offers the saved contacts beside its wallet field. Picking one fills the field; the field's own checks still run on what it holds. A typed address that is a contact is named, and one that only looks like a contact gets a warning to check every character. A private link's page names its maker by the reader's nickname for them, but only once the maker's signature is proven, so an unproven link never borrows a familiar name. Your private orders names the wallet each order is for the same way.

Advances #4811. Still to come: owner-signed shared lists (part 2), and one link per contact when an offer goes to several (after #4810).

> Caveat: the contacts card has unit and component tests; its browser end-to-end spec lands with part 2, which extends the same card.
