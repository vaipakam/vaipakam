## Price guard — one safe rule for reading every price source (#4003)

The price guard now reads every outside contract through one rule: the feed registry, each primary and peg feed, a rate source, the sequencer's state, the Pyth cross-check and each secondary source. Each read is handed a fixed amount of gas, and its reply is taken only when it is exactly the length expected, with every value checked to fit its type before it is used. A source that reverts, answers in another form, answers at great length or spends all its gas is a failed read, and the guard decides what that failure means source by source. The token-rate reference reads its sources by the same rule.

What a failed read means follows the price statements (PRC-030, PRC-040, PRC-041, PRC-130). A primary part that cannot be read is a distrusted price: the read refuses and the price status reads as distrusted, never as "no price". The same holds for a stale or zero primary answer, a sequencer that reads down, and a feed quoted in ETH where no ETH price is set. Only an asset whose settings name no price source at all reads as having no price. This matters where "no price" hands a lender the whole collateral: a step that meets a distrusted price now refuses and waits instead. A secondary source, a Pyth snapshot or a sequencer feed that cannot be read gives no information, and the read goes on under its other rules.

A read that could not be handed its full gas refuses by name (price read out of gas), so a low gas limit can never turn a source into a missing answer. The bounds of the longest read add up to less than the read's budget, and the Diamond now hands the guard the figure the guard needs for its deepest read. That figure is headroom, not gas spent. To keep the longest read inside the budget, the guard holds at most three peg references, and a rate source's bound is 150,000 gas.

When a source is set, the guard checks it answers in the expected form and refuses one that does not. A secondary or Pyth source that refuses the question is still accepted, since it may simply have no value yet. A new view reports what each secondary source's read gives for an asset (unset, removed, failed, no reading, agrees, disagrees), so the daily launch check can report a source that is set but never counts.

Closes #4003

> Caveat: the daily launch check row that reads the new per-source view belongs to the launch check (#3937) and is not part of this change.
> Caveat: the per-facet ABIs and the error catalogue change (one error removed, four added), so the keeper bot needs an ABI sync with this build.
