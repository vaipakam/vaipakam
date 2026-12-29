## Keeper: past-grace loans wait for a missing price without holding others up (Issue #5020)

A loan priced at opening is closed out only at a price the guard vouches for, or once its last sale is over. Until then its default is refused. The keeper's default pass tries one loan a run, and a loan that waits for a price could take that try from one that can close.

- The pass now asks which loans wait before it picks one, by the same rule the attempt itself uses, and sets them aside. Its log names each and says what it waits for.
- The retry of sales that failed does the same when there are more loans than tries.
- Operators get one alert for each asset that has no price source, or whose token does not answer its decimal count, naming the loans it holds. It is repeated once a day while it lasts. When the asset reads again the alert is forgotten, so the next time is reported at once.
- A price that exists but is not trusted now also sets the loan aside. It raises no alert of this kind, because the price watchers already report it.

Nothing new is sent, and no switch is added: this is the existing default pass, behind its existing switch.
