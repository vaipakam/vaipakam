## See, sign and end a reserve refill rule in the app (PR #5309)

The loan page now shows the refill rule on a borrowing's collateral reserve: the most per refill, the most in 24 hours and what is left of it, the amount always kept free, the levels it acts between and its end date. It reads the rule from the owner's own vault, so what is shown is what the vault will check. When the network's switch is off, the page says so, and a rule can still be ended.

The owner sets a rule by typing its limits, reviewing them and signing. Nothing is filled in for them. Anything the contracts would refuse is said before the wallet opens. Setting a rule moves nothing; a later refill moves free balance into the reserve inside the same vault, and nothing leaves it. Ending a rule takes effect at once and needs no acceptance of the terms.

On a loan backed by several assets, the page warns that naming another asset for the reserve ends the rule.

The owner's inbox gets a notice when a rule is signed, when a refill runs, with the amount, the reserve after it and the limit that held it, and when a refill was due but did not run, with the reason. Skipped refills are shown at most once a day for each reason. The activity history lists all three.

Advances #4534.
