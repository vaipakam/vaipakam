## Governance — the daily launch check reads the price guard's sources (PR #4155)

The daily launch check now also checks the price guard's secondary sources on
every chain it runs for. For every asset the guard's feed registry prices, it
reads the guard's new per-source view and asks one question: does each source
the guard is set to ask, and still counts, actually take part? A counted
source whose read fails, that has no reading, or that is not asked because
the asset has no pair name makes the cross-check weaker than its settings
say, with nothing on the chain saying so. The check now reports that as a
difference. A source that disagrees with the primary price is a difference
too, even if it is muted, because a muted source's disagreement still refuses
a price. A muted source that cannot read is not a difference: muting is a
governance step with its own event.

The public line and the issue carry counts only, and the issue key carries no
count, so the same weakness tomorrow is the same issue. Which asset and which
source differ is printed only in the operator's detailed read, because a
source that does not take part is a weaker cross-check and the workflow's log
is public.

The asset set comes from the registry's own history, read back to the
registry's construction. A history that does not reach it is unknown, never a
pass, because an asset set up before the scanned range would otherwise be
missed. A registry reused from an older deploy needs the starting block set
explicitly. Any read that fails makes the check unknown.

Advances #3937. Reads the view added for #4003.

> Caveat: the check covers the assets the feed registry prices. A token priced only through an exchange-rate binding is read through its underlying asset, which the registry does price.
