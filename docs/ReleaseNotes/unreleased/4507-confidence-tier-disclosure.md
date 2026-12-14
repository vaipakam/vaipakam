# Confidence tier: how it is earned and how often it is checked

The whitepaper's "Effective tier" paragraph described a retired model, in which every new asset started at a keeper-set tier and the keeper could promote it. It now states the current rule: a loan uses the lowest of the tier measured on chain, the asset's confidence tier and any hold the keeper has placed; the confidence tier is earned only from depth readings recorded on chain; the keeper can hold an asset lower but never raise it; and governance can only lower a tier. It also says how often the readings are taken: every hour on most networks, and on Ethereum at least every 3 hours once an asset has earned its steps (at most 4 hours apart while gas is very high), with the sale routes checked every minute in between. The tier-measurement paragraph later in the whitepaper now points to this one instead of repeating the old rule.

In the app, the liquidity tier line shown for a pasted token, and the two refusals a confidence step can meet (the top step already held, or a step governance has capped), now carry one line saying the confidence tier is earned from hourly on-chain depth readings (at least every 3 hours on Ethereum once earned) and that the keeper can hold it down but never raise it. The line is translated into every app language that carries the tier copy.

Advances #4507.
