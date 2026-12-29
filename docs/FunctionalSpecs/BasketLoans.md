# Basket loans

A basket backs one loan of a fungible asset with two or three distinct
fungible collateral assets. This describes the functional paths in the
[December 22 release notes](../ReleaseNotes/ReleaseNotes-2026-12-22.md) and
[December 23 release notes](../ReleaseNotes/ReleaseNotes-2026-12-23.md).
Canonical price and vault rules govern supported operations.

## Admission and ownership

- Each collateral leg has an amount and a recorded opening cap. A lender
  offer or slot names the assets it accepts and a positive cap for each.
  An accept or match may use any two or all three admitted assets. They
  must differ from the lending asset and meet the effective minimum basket
  tier. Each leg must have a trusted price and fit within its own exposure
  room. The whole opening refuses if a leg fails. A borrower basket offer
  commits named amounts and fills whole within its maximum borrowing amount.
- Borrowing power sums each leg's value at the lower of its current
  opening cap and the lender's cap. Thinner tiers contribute only the
  governed share beside deeper tiers, 50% by default within 25–75%.
  Equally deep assets receive equal treatment under that limit. The basket
  must also meet the opening health floor. Reviews show each leg's cap and
  recorded opening terms with its amount. Unread inputs cannot appear as
  zero, and no unsupported single-asset review can substitute for a basket.
- Posted offers, matching, signed lender offers and basket slots retain
  their ordinary deadlines, Terms, opening screen, and eligibility rules.
  Basket slots share the lender's one balance, active-slot and closing-day
  limits. A fill checks exposure, minimum fill and each chosen leg's two
  completed price checkpoints. An incompatible or unread tier is skipped
  in keeper discovery. A slot fill neither mints an offer token for the
  slot nor creates an ordinary standing offer for it.
- One lien holds all legs, each counted separately in its asset's set-aside
  and pledged amounts. Acceptance is bound to the acceptor's own vault and
  to the terms and legs reviewed. The lien must agree with those terms.
  On an eligible borrower position move, the lien and assets follow the
  current holder. Short arrival lowers the affected leg's recorded backing
  to the measured amount. Cancellation and release follow position-holder
  payout rules. A reservation and the underlying vault holding are two
  views of the same money.

## Servicing and close-out

- Basket health and repayment reviews use each leg and the protocol's own
  aggregate. A grouped reserve action binds the borrowing reviewed. Lowering
  one leg is assessed against the whole loan and the actual leg remaining.
- Sales use the protocol's order, deepest close-out tier first with larger
  value breaking a tie. Each leg has its own floor, and a sale stops at
  the measured need. The handling fee and capped caller reward are accounted
  once for the operation. The review distinguishes proceeds, debt covered,
  fees, borrower extras and actual asset arrivals. A periodic sale advances
  one eligible period and leaves the loan open. An eligible holder's full
  swap-to-repay closes the loan, and a partial swap applies the ordinary
  partial-payment rules. Exit instructions may close or reduce within the
  reviewed limits and use the protocol's sale plan.
- The liquidation route chooses reduction or close under protocol health
  and grace rules. Between the closing line and 1, a lower configured
  close factor may reduce the debt before grace ends. The default 100%
  close factor closes the whole debt. The caller supplies neither the
  fraction nor the order of legs. Default follows the effective grace end.
- A failed route does not immediately split a priced basket in kind. Until
  the shared failed-sale wait passes, the sale rolls back and the loan stays
  open. A retry after at least ten minutes may settle in kind. An unpriced
  asset can take the in-kind branch without waiting for a sale. A distrusted
  price refuses. A final split accounts for any measured prior sale in that
  step and for the part of each asset owed to the lender, treasury or borrower.
- The lender collects reserved in-kind slices. The borrower sees any
  held remainder by asset and uses the ordinary borrower claim. Refused
  deliveries remain reserved with their entitlement intact and the side's
  token remains available for collection. The statement counts each measured
  sale, delivery and release once. A preview or unit-of-account estimate
  cannot establish a realized amount.

## Network support

A network can enable baskets only after the deployed code supports all
opening, servicing, exit and public read paths. Fresh testnet settings in
this release window keep baskets off. A mainnet launch requires complete
basket coverage and an affirmative launch check. The switch and minimum
tier gate new exposure. They do not close or reprioritize an existing
loan. Partial coverage in a preview, worker, or app does not establish
usable network support. The release notes list remaining servicing and
read coverage separately from the paths already built.
