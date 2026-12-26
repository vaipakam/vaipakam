## Thread — The sanctions services state what they could not read (PR #TBD)

The service that adds addresses to the sanctions list now stops a chain's run when it can't read how many addresses the list still takes that day. It sends nothing there, reports the run as failed, and the next run reads again. A list counts as having no daily limit only when its code shows that it was built before the limit.

Both sanctions services now read their key's roles on a list, and judge them, through one shared rule. The adding service therefore also refuses a key that has been offered the list's ownership, as the delisting service already did.

The delisting service uses the same proof for a testnet stand-in without a refresher: a failed read alone no longer means that there is none.

The adding service's report now gives two numbers for outstanding additions: those that wait for the daily limit, which may take more than one day, and those that this publication doesn't explain.
