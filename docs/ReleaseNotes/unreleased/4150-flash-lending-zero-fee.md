## Secured vault — flash lending at launch: no fee, no Terms call for the borrower

Flash lending goes live from the first day with no fee. The two fee bounds are
replaced by one setting, the ceiling on a lender's flash fee, which starts at
zero and may be set from 0 to 100 basis points by the admin (governance
later), with an event naming the old and the new value. A lender's consent may
not ask more than the ceiling in force, and a draw charges the lower of the
consent's own fee and the ceiling in force. So raising the ceiling never
raises the price of a consent already given, and lowering it lowers every
draw. The settings read reports the master switch, the ceiling in force, the
highest the ceiling may be set and the source limit.

A fee of zero is zero. A free draw is not rounded up to one unit, makes no
call to the platform's fee path and books no fee; the one-unit minimum applies
only to a fee rate above zero. Each lending vault still checks its own
outcome, and at zero fee that check is that it ends holding at least what it
held, so a short repayment or a token that loses part of a transfer still
reverts the whole loan.

The borrower is no longer asked for the Terms: a borrower is a contract, and
most cannot make the acceptance call. Every other screen on the borrower
stays: the sanctions screen, the pause and asset pause, the refusal while the
network is closing, the borrower being a contract, and the borrower not being
one of the lenders it names. A lender's own consent keeps its Terms condition,
at the consent and at every draw.

The master switch stays off in the contract, so a deployment that misses its
configuration fails closed; the launch configuration switches it on on every
network. While a flash loan is open, every read of the platform reverts, so an
outside contract that reads the platform inside a flash transaction reverts
too; integrators read the fee and limit views before the call.

Advances #4150.

> Caveat: the vault code changes (a zero fee is accepted at the vault), so this reaches a chain with the fresh deploy.
