## A signed offer can be made for a list of wallets (PR #4944)

A maker's signed offer could already be left open to anyone or be made for one named wallet. It can now also be made for a list of wallets: the maker signs a short fingerprint of the list, and a taker shows that their wallet is on it when they fill. The list itself is never stored on the network; only the fingerprint is part of the signed offer.

There is one rule for who may take a signed offer, used by every way of filling one (taking it directly, matching it, and the previews). An offer with neither a named wallet nor a list may be taken by anyone. An offer with a named wallet may be taken only by that wallet. An offer with a list may be taken only by a wallet that shows it is on the list. An offer that carries both a named wallet and a list is refused by name, since the maker's intent is unclear.

Being on the list only answers who may take the offer. Every other check still applies to a listed wallet: the sanctions screen, the Terms, the offer's fill limits and the loan's own opening checks. Once an all-at-once offer has been filled, no other listed wallet can fill it again.

A maker can also run the offer in stages that only widen: first one named wallet, then the list from a time the maker sets, then everyone from a later time. The named wallet may take it in every stage. A listed wallet that tries before the list time is told when the list opens. An offer naming both a wallet and a list without a list time, a list time without both, or an open time not after the list time is refused by name.

A maker who names a wallet or a list can also set a time when the offer opens to everyone. Before that time only the chosen wallets may take it; at and after it, anyone may, read the same way as the offer's expiry. A time at or after the expiry never arrives, so the offer stays for the chosen wallets. An offer that sets an open time but names no wallet and no list is refused by name, so the time has one meaning.

The signed offer's typed shape gains three fields, after the repay-by date: the list fingerprint, the list time, then the open time, so apps, the keeper and anyone signing offers must use the new shape.

Closes #4810
