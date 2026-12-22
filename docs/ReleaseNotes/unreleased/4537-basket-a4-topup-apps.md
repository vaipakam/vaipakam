## Indexer, agent and app fixes — basket loan collateral top-up in both apps (advances #4537)

A borrower holding a basket loan can now set up a collateral top-up from the loan's page in both the app and alpha05. The steps are: name one of the basket's priced collateral tokens as the top-up token (the loan's borrowing opens in the same step if it has none), add some of that token to a reserve in the borrower's own vault, set a start level and a target level for the health factor, and later turn the top-up off or take the reserve back.

Each step shows the facts it depends on before anything is signed: the basket's tokens and whether each has a price the protocol reads, the borrowing, what is reserved now, the current levels, and what a top-up would move if it ran now. A step that cannot be taken says why. Adding to the reserve asks for an exact approval only, and puts it back if the step stops part-way.

What happened is read from the transaction's receipt, never assumed: the token named, the amount added and the total now reserved, the levels recorded, the top-up turned off, and the amount taken back. If the receipt does not show the expected change, the page says so.

The read of the loan's top-up state, the receipt readers and the calls each step sends now live once in the shared library, so both apps read the same facts and send the same calls. Each call names either the loan or its borrowing, never both. When a top-up run now would move nothing, both apps show the reason the protocol's own plan gives (for example, a price that could not be read), and fall back to the general sentence only when the plan names none. A top-up run on a basket loan is reported in the basket token it moved.

The reserve stays in the borrower's own vault, locked for this loan's top-up until it moves into collateral or is taken back. A top-up does not promise to stop a liquidation.

A reserve stays reachable once its loan ends. The loan page finds the reserve through the loan, and a loan that has ended, or whose borrower position moved, counts in no borrowing, so in alpha05 the basket card now says so and points to Claims. Claims in alpha05 now lists both kinds of borrowing reserve, the payment reserve and the collateral reserve (for a basket, the named top-up token), each as its own row that can be taken back whatever the state of its loans. This also covers a collateral reserve set aside for a single-asset loan. The app's own reserve list already showed both kinds.
