## Thread — The indexer, the main app and the website read this release's contracts (PR #5309)

Signed offers carry the maker's limit on price moves, the version of the maker's vault settings, and whether each asset was easily sold when the maker agreed. The shared library, the indexer and the app sign, store and check all of them. Signed offers stored in the earlier form are removed from the book, because the contracts no longer accept them; their makers can post them again.

Each open loan keeps the grace schedule it opened with, and the app and the indexer date a loan by its own schedule. The last interest period of a loan is shown as paid with the loan. Early repayment, taking collateral back and the grace-period sale card each say why a step is refused, and until when, from the contract's own answer. A grace-period sale order says before it is signed that repaying waits until the order's deadline.

A claim lists every part that is still owed. If a token refuses to move, the other parts are paid, the refused part stays recorded, and the page offers the claim again. A payment that waits in the payer's vault is shown with its amount, and anyone can release it to the lender's side. A seller's share that still waits is stated apart from what can be claimed now.

The protocol console shows announced fee rises with the date each takes effect, the yearly limit on the opening fee, and how many fees the treasury figures could not value, so those totals read "at least". The interest fee is no longer payable in VPFI; the lender's discount for holding VPFI is stated as what it is, a lower fee.

An NFT enters a vault by its owner's own send, with no approval. New activity entries, order endings and account-protection steps are named in the activity list, the statement and the notices.

A withdrawal names the least that has to arrive, and the payout list shows it. The vault protection page says when a lock's platform side is still waiting and lets anyone finish it, and marks a payout that a release would only close. Taking an offer whose holder has no vault says so and offers to make that vault. The lender's close-out card decides by the same shared rule as the keeper. Added collateral is sent once more by itself when the wallet's vault settings changed in between.

> Caveat: the screens have been checked with unit and browser-script tests against the contracts' interface, not yet against deployed contracts of this release.
