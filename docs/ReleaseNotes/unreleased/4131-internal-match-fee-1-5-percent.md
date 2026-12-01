## Contracts — an internal match pays its submitter a fixed 1.5% per leg

The fee a matcher earns for submitting an internal match is now 1.5% of the
debt each leg clears, paid from that leg's paying collateral. It was 1%. A
fee that grew with how long a match waited would teach matchers to wait, so
the rate is fixed. The admin can set it anywhere from 0% to 3% (governance
later); 0% is a real setting, and the read-out says whether the rate is the
1.5% default or was set.

The lender is paid first. When a leg's collateral cannot cover both the debt
and the full fee, the fee is cut to what is left, never the lender's share.

No fee is paid to a flagged matcher, nor to a party to the match: the lender
or borrower of any loan in it, or the current holder of any of their position
tokens. In those cases the fee is not taken at all and stays in the
borrower's vault as part of the rest of the collateral.

Every leg now emits one event stating the debt it cleared, the fee paid and
why the fee is what it is: in full, reduced for the lender, withheld from a
flagged matcher, or withheld from a party.

The gas suite carries two new budgets, a two-loan match and a three-loan
chain, each with every leg clearing principal and the fee paid.

The internal match stays switched off on every chain until this is deployed.

Closes #4131.
