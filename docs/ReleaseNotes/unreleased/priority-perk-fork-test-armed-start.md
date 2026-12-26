## Thread — The priority perk fork test starts from an armed deployment (PR #5232)

One fork test proves the priority-routing perk end to end on a deployed
testnet: two credits are bought, each sale is checked against the recycle
bucket and the lifetime spend, and two fills spend the credits one at a time
while an ordinary slot is refused. It could only start from a deployment whose
perk had never been priced, at one old block of a retired deployment. A fresh
deploy sets the price before it opens, so the test had no block to start from.

It now reads the state it finds. Where the perk already has its price, that
price is the one bought at. Where it does not, the price is set on the local
copy and that first setting is checked as before. The default target is the
Base Sepolia deployment recorded in the repository, not a fixed address.

This is a test change. No contract, app or service behaves differently.
