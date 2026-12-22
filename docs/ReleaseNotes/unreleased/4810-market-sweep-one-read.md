## Indexer: the market sweep reads its watermarks once (#4810)

The market summary sweep now reads its three watermarks (the server-time
window, the chain-time window for held signed orders, and the chain's indexed
time) in one statement, and advances its two watermarks together in one
statement. The #4810 chain-time window had raised the sweep from two
statements to five, which left a quiet pass on its 50-query allowance before
the stub heal lanes ran, so a placeholder offer row waited longer to be read.
The sweep now spends the same as before #4810.

The activity statement also records its decision on five newer events (the
term worked out from a due-by date, the collection-run consent and run, and
the grace-period sale order posted and ended): none of them moves an amount
of its own.
