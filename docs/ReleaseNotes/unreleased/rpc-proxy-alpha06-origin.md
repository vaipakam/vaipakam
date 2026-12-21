## Thread — alpha06 may read the test networks through the RPC proxy

The read-only RPC proxy now accepts requests from pages served at
https://alpha06.vaipakam.com. alpha06 is another team's app on our subdomain,
not built from this repository. It routes reads across chains and needs the
proxy as a fallback when public network endpoints do not answer.

The proxy serves only the three test networks today (Base Sepolia,
Arbitrum Sepolia, BNB Testnet), so this is a test-network allowance. alpha06
reads under the same per-caller rate limit as every other caller. An Origin
check stops only other sites' pages, as before, and the rate limit is still
what bounds a script.

On mainnet the proxy allows only apps we deploy and control. alpha06 joins
it there if and when we take the app over; until then it is a test-network
entry, and the change that adds mainnet chains leaves it off. The
configuration comment and the proxy's README say so.
