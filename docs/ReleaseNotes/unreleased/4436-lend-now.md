## alpha05 — "Lend now": lend to waiting borrow requests by hand

A lender who wants to put money out today had two ways in: take one borrow request at a time on the Lend page, or set up Auto-lend and wait for it to fill. There was no view of every request already waiting, and no way to choose several. A new screen, "Lend now" (linked from Lend, at /lend/now), lists the waiting borrow requests for one lending asset, oldest first by the time each was posted on the chain, so the borrowers who have waited longest are seen first. It reads merged contract code only.

Each row states the facts and picks nothing: the amount, rate, term and collateral asked, the loan-to-value with its liquidation level and the new-loan cap where a price exists, the health factor, how long the request has waited, its interest schedule and the block it was read at. A request that repays another loan says so, and one whose collateral has no price says that the lender takes the collateral itself on a default. Filters narrow the list (collateral, highest loan-to-value, longest term, lowest rate, amount range), and one button fills them from the limits of one of the lender's own Auto-lend slots; they never choose for the lender.

For each request the lender picks where the money comes from: the wallet, or one of their running Auto-lend slots on that pair, which lends from the slot's lending balance under the slot's own limits. Every source the protocol's own preview refuses is shown with its reason and cannot be picked. The picks section adds up what leaves the wallet and the lending balance, refuses a set that is more than the wallet, the balance or a slot's free room holds, and counts the wallet prompts it will take.

Sending goes one pick at a time, each through its own reviewed flow: a wallet pick through the existing accept (Terms, the exact approval, a fresh check and the receipt), a slot pick through a new step that checks the fill again with a dry run as the signer just before sending and measures the loan from the transaction's logs. One refused pick does not stop the rest, and the lender can stop between picks. The end shows what happened to each pick, and offers to set up lending on each pair just used.

A slot pick's review states the request's own terms the loan takes on (how interest is owed, its schedule, part repayment and the rest), as a wallet accept does, and its last check before sending stops if the protocol's share of the interest or those terms changed. A new-loan cap of zero is shown as a cap of zero, since it refuses every loan on that collateral. The end list keeps each pick's result after its flow closes.

The list comes from the index, read in pages; if more requests wait than it read it says the oldest may be missing, and if the index cannot answer it reads the newest requests from the chain and says so. Everything else on a row is read from the chain at one block.

Closes #4436.

> Caveat: there is no Anvil spec for the screen yet; its rules, reads and the slot fill are covered by unit tests.
