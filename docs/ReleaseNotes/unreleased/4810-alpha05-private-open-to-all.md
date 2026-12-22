## alpha05 — a private order that opens to any wallet, and its place on the offer book (#4810)

A private order made on alpha05 can now open to any wallet after a set wait (1 hour, 1, 3 or 7 days), never at or after it lapses. The review states that time as part of what is signed. When the maker keeps the offer book choice on (the default once a wait is set), a second signature gives the book the maker's consent: the book keeps the order out of every list until that time and then lists it. With the choice off, the order stays link-only, and the review says that anyone holding the link can take it once it opens.

Your private orders now reads the book's status of each such order by its hash: not kept, kept until it opens, listed, or taken off. A kept order the book does not hold can be scheduled there later with the same consent. A scheduled or listed one can be taken off the book. That step is final for the order and removes the listing only: the note beside it says that whoever already has the order can still take it until it lapses, and only the cancel on the chain stops that.

The private link's page states when the order opens to any wallet and, from that time on the chain's clock, offers the review to any wallet but the signer; before it, another wallet is told until when the order is reserved.

Private links and the device's kept orders move to a new format, since every order now carries the taker-list fields. A link of the earlier format says the order was signed for an earlier version and cannot be taken; kept orders of the earlier format are left on the device untouched and counted with the same sentence. The ticket refuses to sign on a deployment that does not yet run the new signed-order format, rather than produce an order the chain would not take.
