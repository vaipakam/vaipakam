## Indexer, agent and app — the loan page extends by rule; keeper permissions retired

The automatic-extension card on the loan page now follows the extension rule
the contracts apply since K3. It shows what an extension sent now from your
wallet would be: the rate and the term the rule sets, or the reason the
contract would refuse it, by name. It says that anyone may send the extension
once both sides' limits are in force and the window is open, and that the
sender chooses nothing. The old wording, which said the sender picks the rate
and term within the limits, is gone.

The borrower-position holder can now extend the loan from the page. Before
sending, the page reads the preview again and stops if the rate or term has
moved or the contract would now refuse. The holder can also set the
borrowing's term after continuing, 7 or 30 days. It applies at once to every
loan in the borrowing, and the page says when the 30-day default is in effect
because none was chosen.

Because the extension no longer reads a keeper permission, no loan step in
the app does. The Settings keeper card no longer grants anything. It lists
keepers approved earlier, so they can be revoked, and keeps the keeper-access
switch. The per-loan keeper switch on the loan page is removed. A keeper
still holding the extension or roll permission, which the contracts no
longer grant, is shown as holding a permission that does nothing.

Advances #3934.

> Caveat: no Anvil spec drives the extension or the term setting yet; both are covered by unit tests and a post-deploy check on Base Sepolia.
