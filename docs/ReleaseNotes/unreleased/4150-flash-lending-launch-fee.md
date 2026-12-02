## Secured vault — flash lending at launch: a fee from the start, all of it to lenders, no Terms call for the borrower

Flash lending goes live from the first day with a fee. A lender's flash fee must sit inside two bounds the admin sets (governance later): a floor and a ceiling, each from 0 to 100 basis points, the floor never above the ceiling, with an event naming both. Both bounds are 0 in the contract alone; the launch configuration sets both to 5 basis points. The bounds are tested when a consent is set and never again: a consent outside the bounds in force is refused, and a draw charges exactly the fee the lender consented to, whatever the bounds are by then. So a lender's price changes only by that lender's own act; a change of bounds reprices no consent already given and only refuses new consents outside them. A change of the bounds goes through the timelock, and the master switch stops every flash loan at once. A borrower's own fee limit still skips a lender that costs more than it will pay. The settings read reports the master switch, the two bounds in force and the source limit.

The platform's part of a flash fee is its own setting, from 0 up to the yield fee rate in force, with an event naming the old and the new value. It is 0 by default, and stays 0 at launch: the lender's vault keeps the whole fee as free balance, and the platform's fee path is not called at all. A later cut to the yield fee rate caps the part a draw takes at the rate then in force; the read reports both the setting and the part in force. Before this change the platform always took the yield fee's share of every flash fee.

A fee rate above zero is rounded up to at least one unit. A fee of zero is still zero and still possible (the bounds admit 0): it is not rounded up, makes no call to the fee path and books no fee. Each lending vault checks its own outcome, and at zero fee that check is that it ends holding at least what it held, so a short repayment or a token that loses part of a transfer still reverts the whole loan.

The borrower is no longer asked for the Terms: a borrower is a contract, and most cannot make the acceptance call. Every other screen on the borrower stays: the sanctions screen, the pause and asset pause, the refusal while the network is closing, the borrower being a contract, and the borrower not being one of the lenders it names. A lender's own consent keeps its Terms condition, at the consent and at every draw.

The master switch stays off in the contract, so a deployment that misses its configuration fails closed; the launch configuration switches it on. While a flash loan is open, every read of the platform reverts, so integrators read the fee and limit views before the call.

Advances #4150.

> Caveat: the vault code changes (a zero fee is accepted at the vault), so this reaches a chain with the fresh deploy.
