## Borrow now: a lender's shared balance follows the order the borrower chose

When one lender has several Auto-lend settings on the same asset, they all lend from one balance. The borrow screen used to split that balance cheapest first whatever order the borrower picked, so choosing "fewest lenders" could still open two loans where one of the lender's settings could have lent the whole amount alone.

The screen now hands the balance to the lender's settings in the order the borrower chose, which is also the order the platform fills them in. The estimate shown for the other order is worked out on its own split, so comparing the two choices shows what each would really give.

The estimate now replays the platform's own fill, source by source. Each of a lender's settings tries to lend what is still wanted, up to what that lender's balance has left after the earlier fills. A setting whose smallest loan no longer fits is skipped, and the lender's other settings stay in the list to take its place. So the screen no longer promises the whole amount when the platform would lend only part of it. The same holds for a lender offer that lends only its whole amount: once less than that is still wanted, the platform skips it, and so does the estimate.
