## alpha05 — claims and signed orders keep working when the index is down (#4427, part 1) (PR #4442)

When the index cannot list the loans a wallet sold, or the borrowings it set a reserve aside for, the Claims page now reads the chain as well. A position token the wallet holds names its loan, and a lender position the wallet sold stays with it as a retired token, so the loans it sold are found without the index. The page also reads the loans and borrowings this browser has shown the wallet before. It says what it read, how many tokens it read, and what this way cannot find (a token moved to another wallet, or a loan seen only in another browser), and the lookup by number stays.

The rate desk's signed orders depend on the offer book alone. When the book does not answer, the desk now says the orders cannot be shown, that a signed order sets nothing aside, and that they can still be stopped on the chain. A new "Cancel every order signed here" raises the wallet's cancel floor past every nonce this app signs with, so one transaction stops every order signed in the app, listed or not, with no list needed. Its review states the floor before and after, and that an order signed with another tool may sit above it. The result is measured from the transaction's own log.

The per-order and per-nonce cancels no longer wait for the protocol to be unpaused: the chain takes a cancel while paused, and the app had said it could not.

Later parts of #4427 add the market book read from the chain, a second index, and the note where the index and the chain disagree.
