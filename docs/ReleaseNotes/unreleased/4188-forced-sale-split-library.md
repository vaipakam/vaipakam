## Thread — Forced sale waterfall moved into its own library (PR #4318)

The four-way division of a forced sale's proceeds (the caller's incentive,
the lender's side up to the debt, the treasury's handling charge, and the
borrower's extra) moved unchanged out of the forced-sale facet into a small
pure library, `LibForcedSaleSplit`. The facet still resolves the caller's
incentive rate and reads the handling-fee setting, then hands both to the
library.

Nothing a user or keeper sees changes: same order, same rounding, same
figures, same events. The move exists so the order can be proved on its
own: the machine-checked proofs of #4188 check this library directly, and a
proof over a pure function is far smaller than one over the whole sale.

Advances #4188.
