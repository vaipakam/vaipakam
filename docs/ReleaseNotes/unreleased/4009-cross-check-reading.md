## Rate reference — every price confirmed by a fresh cross-check reading, or held (PR #4405)

The price guard can now hold a cross-check source for each asset. Where one
is set, a price is trusted only as the guard's rule allows: a fresh reading
from that source that agrees confirms the price, a fresh reading that differs
beyond the limit refuses it, and a price that has not moved for longer than a
general limit (one hour by default, settable between ten minutes and two
hours under the guard's delay) is refused until a reading confirms it. A
price within a currency peg needs no reading. A reading counts only when it
is positive, sure of itself within the confidence bound, not dated in the
future and fresh within the reading limit; an older reading never displaces
a newer one. Nothing new is gated: the rule applies only where a step
already asks the guard for a price, so repayments, added collateral and
exits are unaffected.

A price refused for want of a reading is a distrusted price in every place
that sorts prices, never a missing one, so a close-out never reads it as "no
price" and hands the lender all the collateral. Its refusal names the asset
and the source. The divergence refusal now names the asset too, so its
selector changed; the price cache keeps the longer refusal whole.

A silent source cannot stop close-outs for ever (PRC-113). Anyone may
announce on-chain that an asset's source holds no counting reading while
its price needs one. From one full wait after that announcement (PRM-114:
one hour by default, settable between thirty minutes and six hours under the
guard's delay) until two waits after it, a liquidation, a time-based default
or a fallback split may use the primary price alone, where that price is
still inside its own feed's update window. Any reading the source publishes
after the announcement ends it, an unsure one included: the source keeps
only its newest reading, so a newer unsure one could otherwise hide a
differing one and revive the announcement. Bringing the source's last stale
reading again does not end it. Time inside any sequencer outage window after the
announcement, every one and not only the latest, does not count toward
either wait (PRC-115), and no announcement can be made during one. The
guard walks back over the sequencer feed's recent rounds to find them; time
it cannot account for counts as outage, so the wait opens later, never
sooner. Those outage reads live in a small stateless contract of their own,
the sequencer outage clock, which the reader pins at deploy and only reads
from: the reader had no room left for the walk. New borrows and withdrawals never proceed on an unconfirmed price,
however long the source is silent.

A differing reading is never lifted by time (PRC-114): it refuses until it
stops counting, or the cross-check is removed under its announced wait. A
removal waits a fixed 48 hours, the same wait as a secondary source's
removal and not the guard's delay, and the owner or the guardian may cancel
it until it is carried out; once carried out it reaches every price version
at once. Setting or restoring a cross-check waits the guard's delay
(PRC-213).
Anyone may record whether such a hold is in progress; the guard then
announces when it starts, while it continues and when it ends, which the
keeper's operator alert follows. The guardian can mute an asset's
cross-check at once, but a mute only refuses more (PRC-122): it lifts
neither refusal, and a muted reading still confirms.

Close-outs are recognised by the outermost entry of the transaction: the
reentrancy guard now records the entry's selector beside its caller, and
the oracle facet retries a close-out's read on the close-out form only
when the ordinary read refused for want of a reading (or, for a price
status, read it as distrusted). The guard's read
budget now covers the cross-check reading and the outage check (855,000 of
the 1,000,000 a price read now holds, raised from 900,000 so the read's own work keeps its room; the Diamond hands the guard 1,190,000 per read, up from 1,080,000).

Closes #4009. The keeper pass that announces silences and records
divergences ships with it, disarmed (the cross-check reading pass, armed by
its own switch); it reads each active loan's assets every minute, sends a
note only when the guard's record would change, and tells the operators.
A token priced by rate is watched through its binding: the pass reads each
nominated token's rate binding and watches the underlying asset in its
place, each asset once however many tokens reach it, and its alerts name
the tokens priced from that asset. A binding it cannot read is named in the
run's log, and the token is not watched in its place.
Attaching the signed reading to liquidations and defaults is #4010.

> Caveat: a rate-priced token is cross-checked on its underlying asset, so its cross-check is set, read and announced on the underlying.
> Caveat: the guard has about 80 bytes of size room left; the new notes and five plain reads run through its reader to fit, with the same interface.
