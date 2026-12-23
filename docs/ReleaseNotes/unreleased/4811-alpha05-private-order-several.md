## Thread — A private order for several contacts in alpha05 (#4811)

A private order on the rate desk could name one wallet. It can now be for several of the reader's own contacts. They tick the contacts, or tick every contact on one of their shared lists at once, and sign once, without gas. It stays one order and one loan: the first of those wallets to take it gets the whole of it, and the protocol refuses any other wallet.

One of the ticked wallets can have the first turn alone, from an hour to seven days, after which the others may take it too. The order can still open to any wallet later, as before. A time that would never come, or would come in the wrong order, stops the ticket with a sentence saying what to change. The review names every wallet and every stage before anything is signed.

The order itself carries one value standing for the whole list, never the list. After signing, the app makes one link per wallet, shown one at a time under the wallet it is for, and each link carries only that wallet's own proof. The page a link opens says when that wallet may take the order and that others may too, without naming them. If the wrong wallet opens it, the page says the link is for another wallet. The page also asks the chain whether the order can still be taken. It says so when the order is already taken, cancelled or lapsed, or when it could not tell, and never calls a closed order open.

The review also says what a link does reveal. Someone holding one can tell roughly how many wallets are on the list, and may be able to check whether an address they already know is one of them. A wallet given the first turn is written in the order, so everyone with a link can find its address.

The wallets behind each list are kept on the maker's device only, with the order, so the links can be shown again. When a wallet is taken off a shared list, the app now asks the chain whether any private order signed on that device can still be taken by it, says so (or that it could not tell), and points to where that order can be cancelled. A signed order keeps the wallets it was signed for.

No change to what moves at a fill or when: nothing is set aside at signing, and a fill draws the maker's side from the maker's own vault, as for any signed order. Advances #4811.

> Caveat: the maker's device is the only place that holds the wallets behind an order's list. If its browser data is cleared, the links cannot be made again; the order still binds until it lapses or is cancelled on the chain.
