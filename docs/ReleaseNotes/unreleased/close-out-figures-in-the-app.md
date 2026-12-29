## Thread — The app shows a loan's figures as a close-out would read them (PR #5309)

The loan page, the positions list and the overdue-loan card now read a loan's health factor, its loan-to-value and the size of a default's sale through the platform's one close-out read. They therefore show the figure the liquidation or the default itself would use at that moment. Most of the time this is exactly the figure shown before.

When one of the loan's assets has only one price source answering, a liquidation may go ahead on that one price for a limited time. The loan page then says so, and until when.

A loan whose assets have no price still reads as not priced. A price that can't be used just now is a different thing: the page says it could not read the loan's health and keeps trying. It never reads as "no automatic liquidation applies".

A loan backed by several assets shows its health factor. It has no single loan-to-value, so none is shown.

The Farcaster card reads the same way. When a loan's health factor could not be read, the card says so in place of naming the lowest of the others.
