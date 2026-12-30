## Thread — A fee rise waits 30 days (#4525, #4536)

Every fee the platform can change now follows one rule. A change that can
make anyone pay more is announced on the chain with its date and applies
30 days later. A change that only lowers a fee applies at once. A change
that raises one part of a fee and lowers another waits whole. The wait
comes on top of the governance delay, and no faster route skips it.

Anyone can read, for every fee, what is in force, its fixed limits and what
is coming with its date. Lowering a fee while a rise waits withdraws the
rise, and the chain records that too.

Every loan records its fees when it opens, and no later change raises them.
When a lender sells their side of a loan, each of the loan's figures becomes
the lower of its own and the one in force, so a sale can lower a loan's fees
and never raise them.

The opening fee gains a limit per year of term, and the fixed limits of the
fees are narrower than before. Before a network first opens, nothing waits,
so launch settings apply as written. Test networks wait one hour.

Closes #4525. Closes #4536.
