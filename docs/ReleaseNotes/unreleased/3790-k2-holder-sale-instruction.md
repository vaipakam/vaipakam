## Thread — Lender exits: the holder's own sale instruction replaces keeper approval (#3790 K2)

A lender position now leaves without its holder only in the way the holder
stated, on-chain, for that loan. The holder sets one sale instruction per
loan: either hand the loan to an Auto-lend slot that agreed to takeovers, at
face value, or sell it to a slot that buys existing loans at exactly a price
the holder names (a share of the principal outstanding, never above par).
Anyone may then carry it out between the instruction's earliest time and its
end time. The person who runs it chooses only the slot, and that choice
cannot change what the holder receives: the holder gets exactly their price,
and a buying slot whose own rule would have paid more still pays that price.

The instruction lapses when the position changes hands by any route, when any
sale or takeover of the loan happens, and at its end time, which is at most 90
days after it was set; the holder can clear it at any time. Any lock of the
holder's positions ends it for good: lifting the lock revives nothing, and a
new one can be set only while the positions are free. The read of an
instruction says whether it can run now and, if not, why. A protected holder
under the lock may still sell by hand, but only at no discount. The keeper approvals that used to let a named key list a position for
sale, complete a sale or sell to a slot above a floor are gone from these
routes, and so is the separate keeper floor setting.

Listing a loan for sale is now the holder's alone, and the separate
"complete the sale" step is removed: the buyer's accept completes the sale in
the same transaction, and a test shows an accept cannot stand without its
completion.

Advances #3790. The keeper passes that run instructions are the keeper
thread's to add, unarmed. The keeper action constants and approval setter are
part K4.

> Caveat: no fee is charged on a sale to a slot today, so the instruction records no fee to hold it to.
