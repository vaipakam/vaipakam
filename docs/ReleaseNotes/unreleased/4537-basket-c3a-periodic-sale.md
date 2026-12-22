## Cash-out — basket loans: the periodic interest sale (PR #4775)

A basket loan (two or three collateral assets) can now settle a period's
unpaid interest the way a single-asset loan does. Once the period's grace is
over, anyone may run the basket's periodic settlement: a fully paid period
only closes, and a short one sells the basket's collateral to the shortfall,
leg by leg in the order the chain sets (deepest tier first), books the
proceeds through the same interest booking the single-asset sale uses, and
advances the period once. The loan stays open; nothing is returned in kind.

Each leg sale states the loan, the asset, the vault it left, the amount sold,
the measured proceeds and its floor, and the step ends with one settled event
naming the keeper, the borrower-position holder and every unit of the
proceeds (lender, treasury share, the runner's reward counted once, any
borrower extra), plus the periodic settlement event the single-asset step
also gives. The close-outs' settled event gains the same treasury interest
figure, so on every basket sale the proceeds equal the lender's net, the
handling fee, the treasury's share of the interest, the reward and the
borrower's extra, and the debt the sale settled can be read from the event.

On an open loan a sale must never leave the basket less healthy. If a leg
sale at its floor, with the reward and the fee, would lower the basket's
health factor (a loan close to its liquidation line), the whole step is
refused by name and nothing moves; the period then follows the ordinary grace
and default path. The keeper's preview names that refusal so its pass can
skip the loan.

Every basket sale, the close-outs included, now reads its slippage floor from
one rule: each leg's own pair and its own calm test, at the stricter of the
tier recorded when the loan opened and the tier now, with the 110% cover test
read on the whole basket through the basket valuation against the debt.
Before, a basket close-out read the single-asset floor per leg, which tested
the cover on that leg alone. An unstamped basket is refused rather than read
at no tier.

The keeper has no pass for this step yet, nor for a basket's liquidation or
default; those passes come in the next wave, and baskets stay off on every
network until they are live. The indexer and app handlers for the new and
changed events follow in parts E and F.

Advances #4537.
