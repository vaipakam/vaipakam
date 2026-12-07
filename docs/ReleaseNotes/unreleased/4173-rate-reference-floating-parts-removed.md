## Rate reference — the floating-only parts removed

Floating-rate loans were not adopted, so every part of the rate reference that existed only for them is gone. The reference stays the check against outside markets for fixed-rate uses: the market link on a rate limit, the warning band, the term average and "market unusual" read as before.

Removed: the cap and floor levels (their proposals, their per-series running totals and their reads), the Diamond's two loan-count entries and the reference's knowledge of the Diamond, the clamped sum, the open-loan count per series, and the rule that kept several older series written while they still had open loans (with its setting and its bound). The errors and events that only those parts used are gone with them. The reference's constructor no longer takes the Diamond's address.

The one change of rule: an asset has one live series and at most one waiting to open. Opening the new series retires the old one in the same step (it says so with its retirement event), and an update writes the newest series and the waiting one. A retired series keeps its checkpoints, and a long average still reaches back through earlier series exactly as it did. A new differential test replays one recorded history, including a new series opened over a live one, and checks that every fixed-rate read gives the figures it gave before this change.

The testnet configuration script no longer seeds levels. The keeper's update pass reads the newest and the waiting series in place of the old list of live series. The unused cap-level preselection helper in the shared library is removed.

Closes #4173
