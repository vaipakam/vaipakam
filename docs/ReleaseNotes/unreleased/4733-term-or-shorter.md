## Full-term lender offers can say "this term or shorter" (#4733)

A lender offer that charges interest for the whole term could only match a
borrower request for exactly the same term. A lender who would happily lend
30 days on those terms also could not meet a request for 20 days, so requests
and offers that differed by a few days never met.

A lender posting or signing a full-term-interest offer can now mark it "this
term or shorter". Such an offer matches a full-term borrower request for its
own term or any shorter one. The loan runs for the borrower's term, and the
borrower owes interest for exactly that term at the agreed rate. The lender
offer keeps its own term for later matches. A request longer than the offer's
term is still refused, and the mark never joins a full-term offer to a
pro-rata request.

The mark is off by default and is a new bit in the offer's existing options
field, so the signed-offer format does not change. Only an ERC-20 lender offer
may carry it, and only when it charges full-term interest: an offer that
charges interest only for the time held already accepts shorter terms, so the
mark is refused there by name. Slots already fill shorter requests and are
unchanged. A direct accept still opens at the offer's own term.
