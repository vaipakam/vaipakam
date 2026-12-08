## Thread — Machine-checked proofs of four money rules (PR #4318)

Four rules about how money moves are now proved by a symbolic checker
(halmos, with the z3 solver) over the real contract code, rather than tested
on chosen examples: a vault pays out for a loan at most what it holds for it;
a loan closes once, and its borrower claim pays at most the collateral lien
it stood on, a lien is released once and a released lien arms no claim; a
forced sale pays the caller's capped incentive first,
then the lender's side up to the debt, before the treasury's handling charge
and the borrower's side; and every fee rate stays within its coded ceiling
for every setting the setters admit.

Three of the rules are proved by induction: the starting state holds the
rule, every function that writes the value keeps it, and a static check in
the run script confirms those functions are the only writers in the source,
so a new writer fails the run. Each proof states its bounds and what it does
not prove; the docs page `docs/procedures/Proofs.md` lists them together.
Amounts (fees, incentives, the claim amounts the repay, preclose,
liquidation and sale steps set) are covered by the tests, not by the proofs:
a rate times an amount is beyond the solver, and the rates are proven. Also
not proven: that each outflow path calls the lien guard. The property first
named on the card, that no claim row is paid twice, does not hold of the row:
three steps re-arm a borrower claim from the live lien after a terminal, so
the bound is the lien, which is what is proven. One writer for claim rows is
refactor work.

Each rule has a recorded mutation, a patch that breaks it in the source; the
run applies each one and requires its proof to fail, so a proof cannot go
quietly vacuous. The proofs run in their own CI workflow (not the fast lane)
with halmos pinned by hash, on contract changes, nightly and on request. No
contract source changes in this PR.

Advances #4188.

> Caveat: halmos 0.3.3 cannot track mapping slots the compiler folds into constants across an external call; proofs keep loan ids open for that reason (documented on the docs page).
