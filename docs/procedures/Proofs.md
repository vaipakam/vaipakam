# Machine-checked proofs of the money rules (#4188)

Four rules about how money moves are proved by a symbolic checker rather
than tested on chosen examples. A symbolic proof runs the real contract code
with every argument (and, where stated, every prior setting) left open, and
the solver either shows that no input breaks the rule or produces one that
does.

- **Checker:** [halmos](https://github.com/a16z/halmos) 0.3.3 with the z3
  solver, pinned by hash in `contracts/test/proofs/requirements.txt`.
- **Proofs:** `contracts/test/proofs/*.t.sol`. Each file states its rule,
  the functions it covers, its bounds and what it does not prove.
- **Run:** `bash contracts/script/run-proofs.sh` (from `contracts/`). Add
  `--mutations` to also check that each recorded mutation makes its proof
  fail.
- **CI:** `.github/workflows/proofs.yml`, on its own (not the fast lane): on
  pull requests that touch `contracts/src/` or the proofs, nightly, and on
  request. It is not a required check. The static checks, each proof and
  each mutation run as separate jobs (from `run-proofs.sh --list`), each
  keeping its log; the check to read is "Proofs (halmos, pinned)", which
  passes only when all of them did. Run one locally with `--proof <Contract>`
  or `--mutation <file.patch>`.
- **Solver bounds:** at most two z3 processes for a proof, each capped by
  z3's own `-memory` option (halmos's `--solver-max-memory` reaches only its
  in-process solver). Run as one job with a solver per CPU and no cap, the
  fee-order mutation starved a 16 GB runner until it lost contact.
  `FeeCeilingProof` is solved with z3's SMT core, because the default
  bit-blasting of its overflow divisions passes that cap.
- **Build:** the `proofs` profile in `contracts/foundry.toml` compiles `src/`
  with the production settings (viaIR, optimizer 200, `prague`), so the code
  proved is the code deployed.

## How the proofs argue

Three of the four rules are about a value that changes over time (a setting,
a status, a vault figure). For those the proof is an induction:

1. **Base:** the starting state satisfies the rule.
2. **Step:** from *any* state that satisfies the rule, every function that
   writes the value, run with any arguments, either reverts or leaves a state
   that still satisfies it.
3. **Only writers:** `run-proofs.sh` first checks with a grep that the
   functions in step 2 are the only code in `src/` that writes the value. A
   new writer fails that check, and the proof must then cover it.

The grep is a text check, not a compiler-level one: a write through an alias
it does not recognise would slip past it. Each pattern is in the script.

## The rules

### Rule 1 — a vault pays out for a loan at most what it holds for that loan

`VaultLienProof`.

- **Ledger (induction):** a vault's liened figure always equals the liens
  booked outside the loans in question plus each loan's live collateral lien.
  Covered: `LibEncumbrance.createCollateralLien`, `releaseCollateralLien`,
  `decrementCollateralLien` and `incrementCollateralLien`, on either of two
  loans, with any amount. A change to one loan's lien never moves the other
  loan's share, and the vault's own row for each loan always holds what the
  loan's live lien says.
- **Payout:** under that equality, any amount within
  `LibEncumbrance.vaultFree` (the one free-balance rule the outflow policy's
  lien guard applies) is within the vault's token balance and comes only out
  of value above the liens: a vault holding at least its liens still holds
  them after paying it, and a vault holding less pays nothing.
- **Only writers:** the liened figure is written only in `LibEncumbrance`;
  a loan's lien row only in `LibEncumbrance`.
- **Bounds:** two loans (any distinct ids), one borrower vault, one ERC-20
  collateral asset. The
  vault's record is modelled by `ProofLedgerVault`, which applies the real
  ledger code's rules: one row per lien moved together with the liened
  figure, and a decrement past either is refused. A new lien also states its
  loan's terms to the vault; that step moves no amount, is not modelled (an
  empty entry stands in for it) and is held by `VaultLienRowsTest`.
- **Not proven:** that every outflow path calls the lien guard (the routing
  inside `VaultOutflowFacet`, held by the outflow tests and
  `check-raw-payouts.mjs`); the consolidation re-key of a lien to another
  vault; a lien backing a parked lender leg; NFT collateral; a lien opened
  under the owner's signed commitment (the vault checks more there and books
  the same amounts); a basket loan's lien.
- **Mutations:** `rule1-free-ignores-liens.patch` makes the free balance
  ignore liened value (the payout check must fail);
  `rule1-release-keeps-figure.patch` leaves a released lien's amount in the
  liened figure (the ledger check must fail).

### Rule 2 — a loan closes once, and its borrower claim stays within its lien

**The loan half:** `LoanCloseOnceProof`.

- **Induction step:** from a closed status (Repaid, Defaulted,
  InternalMatched, Settled), any of `LibLifecycle`'s four transition entries
  with any arguments either reverts or moves the loan to Settled; from
  Settled nothing succeeds. A sequence check of up to three transitions
  (each taken or skipped) confirms it directly.
- **Only writers:** a loan's status is written only in `LibLifecycle`;
  `LibLifecycle.initialize` (which writes Active) has one caller, in
  `LoanFacet`, on a newly numbered loan; no code writes or deletes a whole
  loan record.
- **Bounds:** one loan; the sequence check is three steps (the induction
  covers any length).
- **Mutation:** `rule2-repaid-reopens.patch` lets a Repaid loan return to
  Active.

**The claim half:** `BorrowerClaimLienProof`. The rule proved is: across a
loan's life the borrower claim pays at most the collateral lien it stood on,
the lien is released once, and a released lien arms no claim.

- **Release once:** releasing a loan's collateral lien takes exactly that
  loan's live amount off the vault's liened figure and the pledged total,
  leaves the other loan's lien as it was, and marks the row released with a
  zero amount. A second release, or a decrement, then changes nothing.
- **Released arms nothing:** a released row reads zero whichever way a
  claim step reads it. The static checks hold the other half: a borrower
  claim is re-armed (`claimed = false`) in one place,
  `LibBorrowerCollateralClaim.record`, whose figure is zero for a released
  lien, which arms nothing at zero and sets the claim's amount to that
  figure.
- **Pays at most its lien:** after the claim's release, the vault's liened
  figure is exactly the other loan's lien plus the liens outside these loans
  (the release check). Rule 1's payout check holds for any liened figure, so
  an amount the free balance admits leaves those liens covered: a claim
  cannot reach collateral another lien holds. The two checks are composed by
  that argument; run as one check, the solver timed out.
- **Bounds:** as rule 1.
- **Mutations:** `rule2-release-keeps-amount.patch` leaves a released lien
  its amount (the proof must fail); `rule2-rearm-ignores-released.patch`
  makes a defaulted fold re-arm from a released row (the static checks
  must refuse it).

**Not held: "no claim row is paid twice".** The card first named this
property. It does not hold of the claim row: `ClaimFacet` and
`FallbackCustodyFacet`, for a loan that ended Defaulted, record the
collateral its live lien still holds for the borrower side
(`LibBorrowerCollateralClaim.record`), which writes the row's claimed flag
back to false after a terminal. So the row's
flag is not a once-only guard, and the bound on what a borrower claim pays
is the lien, which the claim half proves. Giving the claim rows one writer,
so that a once-only property can be stated and proved of the row itself, is
refactor work (design ruling on #4188).

**Not proven, held by the tests:** the claim amounts that the whole-row
writers set (repay, preclose, swap-to-repay, liquidation, sale settlement),
and the two fallback steps that set the borrower row from the fallback
snapshot (`FallbackCustodyFacet`'s shortfall step and the match leg's
rescale of the snapshot, now in `FallbackMatchLegFacet`, which wave 4 split
off `RiskMatchLiquidationFacet`). The static checks name those two as the
only computed arms, so a new one fails the run. Also not covered: a lien
backing a parked lender leg (its release is the lender side's), an increment
re-creating a released lien (the fallback entry liening again, a new lien),
and NFT collateral.

### Rule 3 — liquidation ordering

`LiquidationOrderProof`, on `LibForcedSaleSplit.split`, the one division
every forced sale books its proceeds by (the periodic-interest sale, the
health-factor liquidation and the liquid time-based default, all through
`ForcedSaleFacet.sellToNeed`).

The order is design ruling A (2026-12-02): the caller's capped incentive
first, at most the coded share of min(proceeds, debt); then the lender's side
gets what the loan owes before the treasury's handling charge and the
borrower's side get anything.

- The four parts add up to the proceeds exactly.
- The incentive is taken first and is exactly the coded share (the rate, at
  most 20%) of min(proceeds, debt), floored, and never more than the
  proceeds. That it is at most min(proceeds, debt) itself follows from the
  rate being under 100%; that step multiplies two open values and is
  arithmetic, not machine-checked.
- The lender's side takes everything after the incentive up to the debt.
- The handling charge and the borrower's extra are paid only once the
  lender's side is whole, and the borrower's extra only once the handling
  charge is paid in full.
- **Bounds:** the incentive rate is at most 2,000 bps and the handling fee
  rate at most 5,000 bps, the ceilings rule 4 proves; any amounts. The
  specification's incentive ceiling is 3%; the setter admitting 20% is the
  bug tracked as #4236, and the proofs' `MAX_INCENTIVE_BPS` moves with that
  fix.
- **Not proven:** that the facet then pays each part to the right party; the
  partial liquidation's proportional split (`LibEntitlement`), a different
  rule.
- **Mutation:** `rule3-fee-before-lender.patch` takes the handling fee
  before the lender's side.

### Rule 4 — every fee stays within its coded ceiling

`FeeCeilingProof`.

- **Invariant:** both figures a fee holds, the one that applies and the one
  announced, are within the fee's coded ceilings (`LibFeeLevels`), and the
  caller's most is never 0, which the reward would read as no limit.
- **Base:** the coded defaults satisfy it.
- **Step:** from any state that satisfies it, each setter of a fee taken from
  an amount (`FeeLevelsFacet`: interest share, opening fee, handling fee,
  caller's reward, in-kind split, internal match fee) and the matcher's slice
  setter, run as the deployed facet with any arguments, reverts or keeps it.
- **Read:** the figure in force is within its ceiling at any time, whether or
  not an announced rise is due.
- **Use:** the opening fee's rate for every term up to the longest an offer
  can carry (4,385 days) is at most 50% and at most the yearly limit by the
  day; the caller's reward is at most the loan's recorded base and most, at
  most 4%, and at most the asset's own limit when the loan recorded one, for
  any proceeds.
- **Sale:** what a sale leaves on a loan is, figure by figure, never more
  than the loan's own record, and a recorded caller's most never becomes 0.
- **Only writers:** the fee levels are written only in `LibFeeLevels`; a
  loan's recorded fees only in `LibLoanFees`
  (`check-loan-fees-writer.mjs`, pre-deploy step 1d6b).
- **Not proven:** the fee amounts. Each is a rate times an amount, floored
  (`Math.mulDiv` for the initiation fee). Those products are nonlinear and
  the solver does not close them; the rate is what is proven.
- **Mutation:** `rule4-treasury-fee-unbounded.patch` removes the treasury
  fee's bound from its setter.

## Amounts are held by the tests, not by these proofs

What these proofs fix is rates, ceilings, orderings and the lien ledger. The
amounts computed from them (a fee, an incentive, a claim's amount on the
whole-row writers) are a rate times an amount, or a figure assembled by a
facet, and are held by the ordinary tests. Each rule above says where.

## Two checker limits found while writing these

- **Products of two open values** (an amount times a rate) are beyond what
  the solver closes in reasonable time. The proofs therefore prove rates and
  orderings, and say where an amount bound is arithmetic instead.
- **Mapping slots the compiler computes in advance.** With a constant key
  (say loan 1), the optimizer folds the slot into a constant, and halmos
  0.3.3 cannot map it back to its mapping. After an external call that
  writes storage, it then reads that slot as empty and reports a failure a
  forge replay does not reproduce. The proofs leave loan ids open (chosen by
  the solver) so every slot is computed at run time. Keep any new proof that
  calls out (a vault, a token) to open keys as well. A self-call to the
  proof contract has a similar fault, so the proofs call library code
  directly and let a refused step end its path.

## Mutations

Each patch under `contracts/test/proofs/mutations/` breaks one rule in
`src/`. Its `# proof:` line names the proof and its `# check:` line the
check it breaks (a `# proof: static` patch is refused by the static checks
instead). `run-proofs.sh --mutations` applies each alone, runs only that
check, requires a counterexample from it, and restores the tree. A mutation
stops at its first counterexample and runs one solver with a larger cap: the
fee-order mutation's counterexample needs z3 to solve the real 256-bit
multiply and divide, which took about 7 minutes and 4 GB locally. A proof that still passes
under its mutation has stopped checking its rule. When the code a patch edits
moves, regenerate the patch; a patch that no longer applies fails the run.

## Reach: a proof must be able to succeed

A proof asserts only over the paths that succeed. If every step it drives is
refused, it passes having checked nothing. That happened once: the lien
entries moved onto a vault call the stand-in vault did not answer, and both
lien proofs stayed green until a mutation showed it.

So a proof contract declares `reach_` functions beside its `check_` ones.
Each drives one step with a non-zero amount and ends in `assert(false)`,
placed after the step has returned and moved the figure it should.
`run-proofs.sh` runs them with each proof and requires a counterexample from
every one: a `reach_` function that passes means the step can no longer
succeed, and the run fails. `VaultLienProof` and `BorrowerClaimLienProof`
must declare them; add them to a new proof whose steps call out of the code
under proof (a vault, a token, a self-call).

## Changing the checker

Bump halmos by editing `contracts/test/proofs/requirements.in` and
regenerating the hash-pinned file:

```bash
cd contracts/test/proofs
uv pip compile requirements.in --generate-hashes --python-version 3.12 \
  --python-platform x86_64-manylinux_2_28 -o requirements.txt
```

Then run `run-proofs.sh --mutations` and commit both files together.
