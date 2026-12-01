## Thread — Auto-lend slot figures stated as an event (PR #4096)

Every Auto-lend slot now states its outstanding principal and its reserved capital in one event, `SlotLedgerSet`, each time either figure may have moved. The event names the slot by its owner, lending asset, collateral asset and slot number, and names the loan whose move caused it, or zero when no loan moved (a slot's terms or capital changed).

It is emitted from the one place in the market ledger every slot figure passes through, and every writer of either figure reaches that place in the same step: setting, funding, withdrawing and re-committing a slot, the backstop's seed, a fill, a takeover, a roll, a release, and every principal move of a held loan inside a repayment, default, claim, liquidation or sale. So the last event for a slot always states the figures that are stored for it, and an indexer can follow each slot without reading the contract.

Nothing else changes: no figure and no fund flow moves, and the event is emitted after the figures are written.

The planned single lending balance per lender and asset (LendingBalanceDesign) removes a slot's own capital, so this event's capital figure is short-lived: that change drops it from this event and adds a balance event in its place.
