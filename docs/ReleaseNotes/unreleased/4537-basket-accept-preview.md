## Basket loans: one read for what a basket accept would meet (#4537)

The app can now ask, in one read, what accepting a stored basket offer would
run into before anyone signs. Give it the offer, the party who would accept
and the legs they would sign. It answers with each leg's asset, in the order
the loan would open them, and with two codes per leg: the risk-access block
of the offer's holder and that of the acceptor, each for the lending asset
paired with that leg. It also gives the basket's opening verdict: its
borrowing power, its opening health factor, and the refusal the accept would
raise, if any.

The read uses the accept's own code, so the two cannot drift. The legs are
composed by the accept's leg rule, which refuses by name a leg the offer does
not allow. Each pair is read against the same live tier and standing consent
the accept's gate reads; every code is 0 while the gate is off. The admission
and the opening verdict are the ones the opening runs. An admission refusal
(the basket switch off, a leg without a price, the wrong basket shape) comes
back as the refusal, with power and health factor 0, not as a failed read.
A read that runs short of gas is not a refusal: it fails by name, so the
answer never depends on how much gas the caller gave it. When the verdict is
clear, each leg is also checked against the lowest liquidation line the
borrower accepts for it, the same check the opening makes when it records the
legs, and the first leg below its bound comes back as that refusal.

It does not check the acceptor's signature or nonce, whether the offer is
still open, or the funding, and it says so. An offer that does not take a
basket is refused by name. Until part B's collateral hold lands, an accept
that this read clears still stops at that step.
