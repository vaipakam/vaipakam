## alpha05 — Home becomes the dashboard: your money at a glance

Home now opens with what needs the user, then "Your money at a glance": four
totals, each one figure in the protocol's unit of account as of a stated
block and time. Free in your vault is what may be withdrawn now; Lent out is
the principal still owed on the lender positions the wallet holds; Borrowed
is what is owed now, interest to date included, from the protocol's own
repayment amount; Ready to claim is the same total the Claims page leads with.

Every asset is valued by the protocol's own rule at one block, debt rounded
up and assets rounded down. An asset with no price is never counted as zero:
the figure says how many it left out and lists them; a figure whose every
asset is unpriced reads "No price", and one any part of which could not be
read reads "Not read". Each figure links to the page where it is acted on:
Vault, Positions narrowed to lending or borrowing, or Claims. Vault, Claims
and Home now read through the same shared hooks, so the three cannot
disagree. Advanced adds the per-asset amounts behind each total.

Home's loan list now shows the five most urgent loans with a link to the
rest on Positions. Charts, percentages, rankings and nudges stay off Home.

Advances #4521. The amount out per lending setting and the export link
(#4103) come in a later change. The rule is RB-GLANCE in
docs/DesignsAndPlans/Alpha05AppDesign.md.
