## Lender cash-out — the backstop's absorb route is removed (claims side of #4137)

The platform no longer buys a lender's share of a loan left in the fallback
state. Under the owner decision to retire the backstop before the tag, the
absorb route (Role B) is gone: the lender's opt-in, the keeper-run cash
buyout, the absorb cash buckets, caps and exposure figures, the warehoused
collateral count, the absorb switch, and the governance facet that seeded,
capped, swept and withdrew them. A loan in the fallback state now ends one of
three ways only: the borrower cures it, the lender claims (a retry swap, else
the split in kind), or the dated end finishes it in kind.

With only one place a fallback lender slice can go, the custody host's
disposal now takes the loan alone and always moves the lender slice into the
stored lender's vault. The `ToBackstop` custody move, the seller-claim split
of a backstop payment, the advance's booking of a backstop payment, the
registry-aware block the absorb needed, and the `BACKSTOP` outflow reason are
removed with it (reason 17 is left unused rather than reassigned). The
indexer, the app's activity labels and the shared activity tables drop the
two retired events, and the statement's fallback move table follows the
custody move list.

Every chain crosses this by fresh deploy: the change removes storage fields,
and the curated facet refresh now refuses any Diamond that does not already
route the new one-argument disposal entry. The origination side of the backstop (Role A, the
backstop vault, its daily limit and its keeper step) is removed separately on
the Auto-lend side of #4137.

Advances #4137.
