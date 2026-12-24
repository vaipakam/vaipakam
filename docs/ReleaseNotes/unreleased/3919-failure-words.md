## Thread — The failed transaction pass describes a failure in its own words (#3919)

The failed transaction pass reads transactions from a network node and, on some networks, from a block explorer. When one of them does not answer or refuses a request, the pass records why, and the reason appears in its gap records and its operator alerts.

That reason is now always written by the platform: which read failed, the kind of failure (no answer, rate limited, the block's state is no longer held, the call reverted, refused), and the numeric code. The other service's own error text is used only to tell those kinds apart. An unexpected program error is named by its type and place, without the value it failed on.

The rule lives in one shared node client, which the hourly chain checker uses too. What the pass does on each kind of failure is unchanged.
