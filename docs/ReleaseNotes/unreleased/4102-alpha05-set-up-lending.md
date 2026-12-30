## alpha05 — set up lending for several collaterals at once (PR #5309)

A lender can now set up lending in one go: one lending token, one balance, and
separate limits for each collateral they accept. Lend links to a short guided form.
The amounts, rates, terms and loan-to-value limits are the lender's own; nothing is
filled in for them. A pair that already lends opens on the limits recorded for it,
and what is typed replaces them.

Beside each collateral the form states what the platform says of the token now: its
price, its liquidity tier and its highest loan-to-value for new loans. Rates that
past loans opened at are shown as a fact beside the rate field, or the form says
that there are too few loans to show them.

The review has one part per collateral. It says how the parts share one balance: a
pair's largest exposure limits what it can lend and sets no money aside for it.
Everything is recorded in one transaction, so if one part cannot be recorded, none
of it is. The finish card reports each part as the transaction recorded it.

Positions now shows one card for each token a lender lends: the balance not lent, and
for each collateral what is lent and what could be lent now. Where a collateral lends
nothing, the card names the first reason, such as new terms still waiting, a paused
token or a missing price. A figure that could not be read says so and is never shown
as zero. "Stop new fills" switches off one collateral in one step, also while the
platform is paused, and says what continues: the open loans and the balance.

Advances #4102.
