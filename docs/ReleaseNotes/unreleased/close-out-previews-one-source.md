## Thread — Previews that answer as a close-out would (PR #5309)

Some assets are priced by one main source and confirmed by a second. When the second source goes silent, anyone may announce it, and after a full wait a liquidation or a default may go ahead on the main source alone for a limited time. New borrowing and withdrawals may not.

The platform now has one read that answers as those close-outs would. A keeper, an app or the flash-loan liquidator asks it for a loan's health, the size of a sale, the terms of a discounted liquidation, or what an instruction would do, and gets the figure the step itself would use at that moment. It also says whether that figure rests on one source, and until when. Outside such a silence each answer is exactly the ordinary view's own. A question that cannot be answered comes back with the step's own refusal, and never holds up the others asked with it.

A borrower's own protection uses the same prices. The collateral top-up runs during the silence. The exit instruction runs only where the holder has switched the calm-market wait off; that switch now also covers a sale priced by one source. With the wait on, the exit skips and says why. The plans, the previews and the events of both instructions say when a run rested on one source, and a top-up's event says when the health after it could not be read, in place of a bare zero. The event for collateral added by hand says the same of its two figures. A top-up's event also names the account that ran it.

Basket liquidations and basket defaults follow the same rule as single-collateral ones. Repaying from collateral by hand, setting an instruction, the periodic interest sale, new borrowing and withdrawals keep asking for both sources.

The three open steps that save a price for later readers now take the platform's reentrancy guard, so they can only ever save an ordinary answer. The check over open steps compares the entries that may rest on one source with the ledger, in both directions.

> Caveat: the exit instruction's preview called on its own reports no price during the silence; an app or a keeper must read it through the new read.

The same read answers for a loan backed by one asset and for a basket loan: the loan decides which view is used, and every answer names it. A question a basket has no view for is refused by name. What a collateral top-up would move now is read in this one place; the reserve's own view states the reserve and its instructions, and no longer repeats the plan.
