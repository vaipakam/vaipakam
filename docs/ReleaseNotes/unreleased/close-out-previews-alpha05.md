## Thread — alpha05 reads what a close-out would do (PR #5309)

A loan's page, the loan lists and the steps a party may run themselves now take their figures from the platform's one close-out read. The health factor and loan-to-value a borrower sees are the ones a liquidation or a default would use at that moment. If an asset rests on one price source because the second one is silent, the page says so and until when.

The top-up, the exit and the default cards read their plans in the same place. A top-up plan that could not be read is stated as unread, on the card and in the reserve facts. It is no longer possible to mistake it for "nothing due", and no step is offered on it.

A default whose sale the protocol would not size now is told apart from a read that failed. The page gives the protocol's reason and names the asset where the refusal does, then asks again on each read. No sale venue is asked while it waits.

For a loan with several collateral assets, the exit card says whether the instruction is due, skipped, waiting or refused, and that this page does not send it. No single-sale figures are shown for such a loan. Its default is described the same way.

The shapes of these answers now come from the exported contract interface, so a later change stops the build and not the reader. Screens that prepare adding or taking back collateral keep the ordinary reads.

> Caveat: on a network whose contracts do not have the close-out read, these figures are shown as unknown. alpha05 is published again only after the fresh testnet deploy, which has it.
