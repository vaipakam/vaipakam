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

The testnets run with every feature on that is ready to run: matched
refinances, interest by period, lender advances, prepay listings (at a 2%
buffer), the keeper reward and the discounted liquidation, and swap-to-repay
by limit order on Base Sepolia, the one testnet with the order protocol.
Loan-to-value caps by liquidity tier follow later on each network, once its
test assets have earned a tier; the keeper's hourly readings that earn it are
armed at the deploy. The discounted liquidation has no read of its own, so the
readback tells its state from the error a simulated call answers.

The fork scenarios, which drive a deployed Diamond as a user would, now state every field of the offer and the acceptance they sign, and a test holds those fields to the checked-in contract interfaces. A deploy rehearsal can run them on its own forks before a deploy (`RH_FORK_SCENARIOS=1`); the result is a line of its report. The settings file's malformed read-backs are reported by name, and the check on collateral reads counts a value that is updated in place as read.
