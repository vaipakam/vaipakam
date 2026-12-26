## A rebuild of the index is not reported finished on an old chain reading

While the indexer rebuilds a network's records it says so. It now stops saying
so only when the latest reading of the chain is at or ahead of what it has
read, and close to it. A provider that is behind can no longer end the notice
early.
