## Indexer, agent and app fixes — the pending lane keeps its room in the indexer's query allowance

Each indexer pass has an allowance of 50 database queries. The pending lane is the part that lists events not yet final. It is best effort and runs late in the pass, after the scan. In #3945 it had about one spare query left, so any new read added earlier in the pass would have made the lane skip on every pass. Its events would then always show as "unknown".

The pass now reads the rental and Auto-lend seed steps' progress marks in one query instead of two. A seed that is already done is not called at all. A quiet, up-to-date pass now spends 30 queries before the lane. That leaves the lane its own cost plus that much again to spare.

A test now runs such a pass with one lane's whole cost taken off the allowance and requires the lane to still refresh. A new read added ahead of the lane will fail that test. Before, it would have quietly starved the lane.

The lane still has no reserved share during the scan. On a busy block range, recording final events comes first. The lane skips that pass with a log line, and if it goes unrefreshed long enough it is shown as unknown, not as empty.

Closes #3945. Part of #2221.
