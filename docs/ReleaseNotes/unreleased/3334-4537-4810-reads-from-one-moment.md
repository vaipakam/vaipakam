## Several services now read an order or a loan at one moment, and say so when they can't tell

**Handing grace-period sale orders to the order relay (#3334).** The service that passes these orders to the outside order book read an order's identifier and its contents in two separate calls. If the order was replaced in between, it could have passed on one order's identifier with the other's contents. Both are now read at the same block. The same change covers the platform's own buyback orders.

The waits between retries now match what was documented: 5 minutes after the first try, then 10, 20 and 40, then every hour. Before, the first retry waited 10 minutes. A try that the shared request budget refused never reached the relay, so it no longer counts and no longer lengthens the wait.

**Collateral of basket loans and offers (#4537).** A passing fault at the network provider could be taken as the chain saying "no collateral here", which removed a basket's correct collateral from the records. Now only the contract's own answer that it doesn't have this read counts, and even that never removes collateral already recorded. After a passing fault the record is read again. One loan or offer that keeps failing no longer holds up the others.

In the app, the card for collateral still waiting for a lender reads everything at one block. If the part held for the borrower can't be read, the card says the amounts couldn't be read, instead of showing too much.

**Private orders on the offer book (#4810).** After the chain replaces recent blocks, the book checks again whether an order was filled or cancelled. During that time the order's status said it was listed and open. It now says the book is checking, and the maker can still take the order off. An order withdrawn while its status was being read now always shows as withdrawn.

**Liquidation figures.** A basket loan closed by handing over its collateral, with nothing sold, no longer counts as a liquidation sale.

No funds move differently.
