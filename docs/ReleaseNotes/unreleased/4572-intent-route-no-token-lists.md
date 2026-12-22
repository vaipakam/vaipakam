## Repay-with-collateral limit orders: no admin token lists (#4572)

Committing a repay-with-collateral limit order no longer asks whether the
loan's lending asset and collateral are on two admin-kept token lists. The
lists, their setters and getters, their two events and the refusal for a
token not on them are gone. The platform does not gate which assets may be
used, and the lists were the one place this route did.

The route already measures every amount it moves, and that measurement is
what keeps an odd token from settling a loan wrongly. At the fill, the
borrower's vault must drop by exactly the committed lot; the lending asset
that reaches the platform must be exactly the order's taking amount, and at
least the live floor; and each payout leg (the lender's and the treasury's)
is measured as it arrives. A token that moves other than asked makes the
fill revert by name, and the commit stays cancellable with nothing moved.

New tests drive a fee-on-transfer token and a rebasing token, as the
collateral and as the lending asset, through the commit, the fill and the
settlement.

The two storage slots that held the lists keep their places under retired
names and are no longer read or written. This reaches a chain by fresh
deploy.

Advances #4572
