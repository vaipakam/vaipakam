## alpha05 — a private loan by link (PR #<n>)

Two people who already agreed a loan can now do it without posting to the shared offer book. On the rate desk's ticket a third way to send, "for one wallet you know", takes the other person's wallet address and signs a gasless order that names that wallet as the only one allowed to take it. The protocol already checks that named taker at the fill, so no contract changed. The review says which wallet it is for, that the order is listed nowhere, and that the platform knows neither party and vouches for neither.

After the one signature the app shows a link, a copy button and a scannable code. The link carries the signed order and its signature after the `#`, which a browser keeps to itself, so no server holds it on the way. To keep the code easy to scan, the order travels as its field values in the signed type's order, compressed; reading it back rebuilds the order's canonical text and refuses anything that does not round-trip to exactly that text. An edited link reads as a different order whose hash the signature does not cover, so the fill refuses it.

The order is kept on the signer's device under "Your private orders" on the desk, with where the chain stands on it, the link again, the ordinary on-chain cancel, and a way to forget it on that device (which changes nothing on the chain). The list lives in that browser only and says so; losing it loses the link, not the order, which still binds until it lapses or is cancelled.

The link opens a page that states, before any wallet step, the network, who signed it, the one wallet that may take it, the terms, until when it can be taken, the fee limits the signature carries, what happens if the loan is not repaid, and that the platform vouches for neither party. Any other wallet is told the offer is for another wallet and is offered no review; the protocol's own preview of that wallet's fill refuses it as well. The named wallet gets the ordinary signed-order review, with every check an accept runs.

On a repaid loan, either party can choose "Lend again" (or "Borrow again") on the same terms: it fills the desk ticket for a private order with the other party's wallet, the same tokens, term, rate, amount and collateral, and signs nothing until the person reviews it there. A loan with non-token collateral says it cannot be repeated this way.

Closes #4204.

> Caveat: the private-orders list is per browser; a link made on one device cannot be shown again on another, and the order can then only be cancelled from a device that still holds it, or left to lapse (the ticket's longest choice is 30 days).
> Caveat: "Lend again" appears on a loan whose status is repaid; once both parties have claimed and the loan reads as settled, it is no longer offered.
