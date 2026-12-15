## Keeper thread — the simpler loan opening fee (PR #4409)

The loan opening fee now follows one plain rule, counted per day. A loan up
to the first period pays the first-period rate by the day; a longer loan
pays the first-period rate plus a yearly rate added by the day for each day
past the first period. The defaults are 0.2% for the first 30 days and 0.8%
a year after that, so seven days pays about 0.047%, thirty days 0.2% and one
year about 0.93%. There is no step anywhere on the curve, the amount is
rounded down, and an extension pays the fee at the new total term less the
fee already paid for. This replaces the term curve of #3649.

The fee is now divided in fixed slices of what the borrower is charged:
20% to a third party who made the fill, 20% to a named integrator, 10% to
the inviter during the referral period, and the remainder, never under half,
split half to the treasury and half to the reserve. An invited borrower is
charged 10% less. On $10,000 for 30 days, a borrower who was not invited is
charged $20 (matcher $4, integrator $4, treasury $6, reserve $6); an invited
one is charged $18 (matcher $3.60, integrator $3.60, inviter $1.80, treasury
$4.50, reserve $4.50). No slice depends on another. A slice with no payee,
or one that is refused or cannot be delivered, stays in the remainder and
the loan still opens. Nothing is paid to a party to the loan or to a flagged
wallet, so a borrower or lender who accepts an offer directly earns no
matcher slice. An extension's added fee has no slices and is split between
the treasury and the reserve. The 0.1% principal floor on the opening fee,
the part above it, the per-loan share ceiling and the order of reduction are
gone.

Every setting has coded limits: the first-period rate 0% to 0.5%, the first
period 7 to 90 days, the yearly rate 0% to 2%, each slice 0% to 30% with the
three together at most 50%, the invited reduction 0% to 30% and the
treasury's part of the remainder 25% to 75%. Zero is a valid value for every
rate. Each setter records who changed it and the old and new values, and
one read returns every value in force with its limits. A change applies only
to loans opened afterwards. The matcher's payment is now stated by an event
of its own, and the statement shows it as received.

The app, the alpha05 app, the indexer, the shared settings reader, the live
checks, the admin settings page and the error list follow the new rule. The
storage of the fee settings changed meaning, so this reaches a chain only by
fresh deploy.

Closes #4226.

> Caveat: the fee tier figure used for a party's full tariff still reads the first-period rate (#4185).
