## alpha05 — run it yourself, part 2: payments, rental rent and the top-up

The loan page now offers three more steps that anyone may send, so a party is not stuck when the platform's automatic runner is late or stopped. The payment walk of a borrower's standing instructions (interest at each period's end and the repayment at the due date, drawn from the payment reserve) and a rental's daily rent from the prepaid amount are offered to either party once they are overdue: past the runner's own interval plus a 15-minute margin, on the chain's clock, the same rule part 1 uses.

The collateral top-up has no due time on chain, so it follows a separate rule from the design thread. It is offered as soon as the protocol's own plan says a run would move collateral now, with no margin, and only to the borrower position holder who owns the borrowing, never to the lender side. The copy says the step is open to anyone, that the runner may send it too, that the wallet pays the network fee, and that a send that arrives second does nothing but still costs that fee. It is never called late. When the plan would skip the top-up (for example, because the price moved too far against a recent checkpoint), the page says why and offers no button.

Every figure comes from the protocol's own plan for the borrowing, read at one block, and from its dry run. The review states that a walk pays or tops up every loan the plan lists in the borrowing, not only the one on screen, and that the amounts come from the borrower's reserves, never from the sender's wallet. Right before sending, the page reads the plan and the dry run again; if the step is no longer due, it says so and sends nothing. The outcome is read from the transaction's own events, including each skip with its reason.

The exit instruction's run and reduce need a sale route and stay for part 3.

Advances #4428.
