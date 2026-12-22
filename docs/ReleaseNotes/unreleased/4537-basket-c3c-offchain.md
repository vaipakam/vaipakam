## Basket loans: exit-instruction runs off-chain (#4537 C3c)

The exit instruction can now run on a basket loan. When it does, the chain
announces the run once and settles it through the same basket repayment
record the borrower's own sale uses, with two new kinds: a close and a
reduction. The indexer now reads those two kinds the way it reads the
borrower's own full and partial repayment: a close marks the loan repaid,
tidies its listing and sale intent, and tells both sides; a reduction
records the new principal and tells the lender a part was repaid.

Which kind means a close and which a reduction is now stated once, in the
shared library, so the indexer's status, notification and statement code
read one rule instead of three copies of the numbers.

The run's own announcement names the holder and whoever ran it, so it
appears in both wallets' activity, with a label in the app and the alpha
app. The loan's figures come from the settlement record in the same
transaction, so the run itself carries no amounts on screen.

The app's nine translated languages also gain the three basket sale refusals
the earlier basket steps added in English only, so every language explains
why a basket sale on an open loan stopped.
