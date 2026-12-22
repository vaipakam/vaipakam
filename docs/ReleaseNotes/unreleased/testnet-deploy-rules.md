## Thread — Fresh deploys only on live networks, and every switch stated

A live network, main or test, now takes new contract code only by a fresh
deploy. The scripts that change deployed code in place run on a local node or
a local fork, and stop on any other network before they read a key. One rule
decides it for all of them, and the pre-deploy check refuses a new script of
this kind that does not ask it.

The launch check's row for basket loans now reads the basket switch together
with the list of steps the deployed code carries. The switch may be on only
once every step works; on any network where it is on earlier, or can't be
read, the row differs. The row for the internal match switch reads the
settings in their present shape again.

The testnet deployment file now states every on/off switch an admin can set,
on every network: a setting that is applied and read back, or an entry that
says who decides it. Claim runs by others, grace-period sales and rate
auctions are off on purpose at the next testnet deploy, and the readback
checks that they are. A switch the file leaves out stops the plan.

> Caveat: eight switches are recorded as awaiting a decision for the testnets
> and stay off as deployed until one is made; the readback shows them.
