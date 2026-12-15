## Keeper — single-collateral passes leave basket loans alone (basket loans, part D1)

A basket loan keeps its two or three collateral tokens in its own record, and
its single collateral field is empty. Every keeper pass that sells a loan's
collateral quotes that single field, so on a basket loan it would quote a sale
of nothing or retry a refused call on every run. Until the basket close-out
routes exist and the keeper is taught to use them (parts D2 and D3), each of
those passes now checks the loan first, at the point where it has decided the
loan's step is due: the health-factor liquidation, the past-grace default and
the in-kind close, the periodic interest sale and the exit instruction run.

The check reads the loan's collateral kind from the contract rather than
inferring it from an empty field, and it fails closed. A basket loan is
skipped with the reason "basket-no-route". A loan whose kind cannot be read,
or whose signals disagree, is skipped as "basket-check-unread" and is never
treated as single collateral. The one exception is the contract's own answer:
a contract with no collateral-kind view predates baskets, so a loan there that
names its collateral is single.

Two reads come before that point and are refused by the contract for a basket
loan: the health factor the liquidator scans, and the exit preview, which
refuses a basket loan whose holder has set an exit instruction. The keeper
reads both refusals as what they are. In the liquidator a basket loan is a
named gap: its health is unwatched, so the scan is not reported complete. In
the exit runner it is a basket skip, kept apart from the unread loans.

Because a pass only asks once the loan's step is due, every such skip is one
the operators need to know about. Each is counted and kept during the pass,
and after the pass's loans the run sends one alert listing them, bounded by
the pass's own deadline so a slow alert channel never takes time from the
loans. Each loan re-alerts only after thirty days per pass and state. Price
checkpoints no longer list an empty collateral address as an asset to
record.

The collateral top-up and the dated fallback end are not changed here: both
simulate before sending, so on a basket loan they send nothing, and their
alert and basket routing come with part D3. The keeper health page's skip
column arrives when the basket branch takes the latest main. No new switch:
the check runs inside passes that already have their own.

Advances #4537.

> Caveat: a basket loan whose liquidation, default, periodic sale or exit run is due is skipped, not acted on, until parts D2 and D3 land; the basket branch must not go to a wave before they do.
