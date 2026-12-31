## Keeper: the top-up pass sees the shared top-up (#4534) (PR #5309)

The keeper's standing-instructions pass decides whether to send a borrowing's
collateral top-up walk from the contract's own plan. Until now it read only
the reserve's plan, so a borrowing whose reserve was empty was held even when
its shared top-up would move spare collateral from its healthier loans into
the weak one.

The pass now also reads the shared step's own plan (`previewSharedTopUp`) for
every borrowing with a loan below its trigger, at the same block. The walk is
sent when either plan moves something. A loan the shared step covers is no
longer named as held for the reserve's skip, and the shared step's own skips
are named on the run's line as "shared top-up". A landed walk reports each
shared move as the loan it went to, the amount and the loan it came from, so
a walk that moved collateral only through the shared step is not held as one
that moved nothing.

On a Diamond without the shared step the read fails and the walk is judged on
the reserve's plan alone, as before; the unread plan is named only where it
could have sent the walk. Nothing new is armed: the pass still runs under
`STANDING_TOPUP_ENABLED`, and the shared step itself stays behind its owner's
setting and the contract's own admin switch.

Advances #4534.
