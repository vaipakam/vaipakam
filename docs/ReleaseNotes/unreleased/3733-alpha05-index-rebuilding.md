## alpha05 — the app says when the index is rebuilding its records (PR #5148)

After a new deployment, or when recent blocks were replaced, the platform's index reads a network's records again from an earlier block. While it does, its lists can be short although the index itself is only seconds old. The app told only the age, so such a list looked complete.

The network line now says that the records are being rebuilt, why, and how many blocks are left. It also says when the index is many blocks behind without a rebuild, and when the index did not say whether it is rebuilding. The offer book, markets, rates, rate desk, orders, activity, alerts and the other lists read from the index carry the same warning above them.

Where a list came back empty during a rebuild, the app no longer says that there is nothing: it says that nothing has been found so far. The offer book and the requests waiting for a lender are then read from the chain as well, and Activity offers its search of the chain. Where the build names more than one index, one that is rebuilding is not chosen while another is complete.

Advances #3733.
