## alpha05 — run it yourself, part 3: the exit instruction

The loan page now offers the borrower's own exit instruction ("sell and repay before liquidation") as a step they can send themselves, so a borrower is not left waiting when the platform's automatic runner is late or stopped. It follows the design thread's rule for steps set off by a condition rather than a date: it is offered as soon as the protocol's own preview says the run is due, with no margin, and only to the borrower position holder who owns the instruction. It is never called late or missed.

The form in force decides the call: a close sells enough collateral to repay the whole loan, a reduction sells part of it to bring the health factor back to its target. The review states the health factor against the instruction's level, the collateral to sell, the least the sale must return, the debt it pays, the holder's tolerance, the calm check's answer, the target for a reduction, that the wallet pays the network fee, and that a send arriving after the runner's does nothing but still costs that fee. The sale and its least proceeds are stated as the protocol's plan at the block read: the run works both out again from the prices when it lands, so they can differ if prices move while the borrower signs.

The sale route is quoted for exactly the amount the preview sells, and the protocol's dry run is read with it at the same block. Right before sending, the page reads the preview again; if the run is no longer due, sells a different amount or would take another form, it says so and sends nothing. When the preview would skip the run (for example the calm check), the page shows the reason and no button; a reduction inside its interval shows when it may run again. A loan whose collateral or lending asset is not a token cannot be sold this way, and the page says so.

The outcome is read from the transaction's own events: what was sold and for how much, the debt paid, any surplus and collateral returned, or for a reduction the principal retired and the health factor before and after; a skip shows its reason.

Closes #4428.
