## Thread — Keeper: the top-up pass knows about reserve refills (#4534)

A borrower can sign a rule that refills a borrowing's collateral reserve from free money in their own vault. The keeper's top-up pass now works with it: a borrowing whose reserve is short but can be refilled is run, and the refill happens first inside the same step.

When a refill is due and cannot run, the pass's log says why, how much is lacking, and from when it is possible if it is only waiting. When one ran, the log states the amount set aside beside what each loan received.

Refills are off until an administrator switches them on. While they are off, or where the borrower signed no rule, the pass behaves exactly as before. No new arming switch is added.

Advances #4534.
